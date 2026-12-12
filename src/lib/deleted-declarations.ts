import 'server-only';

import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { touchesLocalAliasGroup } from '@/lib/local-alias-mutation-guard';
import { lockDeclarationChanges } from '@/lib/declaration-change-lock';
export { lockDeclarationChanges } from '@/lib/declaration-change-lock';

type Refs = { customsId?: string | null; mrn?: string | null };
const GUID_FORMAT = /^[\w.:/\-]{1,128}$/;
const MRN_FORMAT = /^[A-Z0-9]{18}$/;

export function normalizeCustomsRefs(refs: Refs) {
    const ref = refs.customsId?.trim() || null;
    return { customsId: ref?.toLowerCase() ?? null, mrn: refs.mrn?.trim().toUpperCase() || null };
}

export function getRestorationLookup(refs: Refs): { type: 'guid' | 'MRN'; value: string } | null {
    const normalized = normalizeCustomsRefs(refs);
    if (normalized.customsId && GUID_FORMAT.test(normalized.customsId)) {
        return { type: 'guid', value: refs.customsId!.trim() };
    }
    return normalized.mrn && MRN_FORMAT.test(normalized.mrn) ? { type: 'MRN', value: normalized.mrn } : null;
}

export async function findDeletedDeclaration(
    tx: Pick<Prisma.TransactionClient, 'deletedDeclaration'>, companyId: string, refs: Refs,
) {
    const { customsId, mrn } = normalizeCustomsRefs(refs);
    if (!customsId && !mrn) return null;
    return tx.deletedDeclaration.findFirst({
        where: { companyId, OR: [...(customsId ? [{ customsId }] : []), ...(mrn ? [{ mrn }] : [])] },
        select: { id: true },
    });
}

export async function deleteDeclarationsAndRemember(
    companyId: string, userId: string, selector: Prisma.DeclarationWhereInput, expectedCount?: number,
): Promise<{ count: number; found: boolean; aliasBlocked?: true }> {
    return db.$transaction(async tx => {
        await lockDeclarationChanges(tx, companyId);
        const allowed = await tx.userCompany.count({
            where: { userId, companyId, isActive: true, role: { in: ['OWNER', 'MEMBER'] }, company: { isActive: true, deletedAt: null } },
        });
        if (!allowed) return { count: 0, found: false };
        const declarations = await tx.declaration.findMany({
            where: { AND: [selector, { companyId }] },
            select: { id: true, customsId: true, mrn: true, date: true, status: true },
        });
        if (expectedCount !== undefined && declarations.length !== expectedCount) {
            return { count: 0, found: false };
        }

        // A legacy operation never deletes linked records, even when it selected an entire group.
        if (await touchesLocalAliasGroup(tx, companyId, declarations.map(row => row.id))) {
            return { count: 0, found: false, aliasBlocked: true };
        }

        const deletedAt = new Date();
        let count = 0;
        for (let start = 0; start < declarations.length; start += 500) {
            const chunk = declarations.slice(start, start + 500);
            await tx.deletedDeclaration.createMany({
                data: chunk.map(row => ({
                    ...normalizeCustomsRefs(row), archiveDate: row.date, archiveStatus: row.status, companyId, deletedAt, deletedBy: userId,
                })),
                skipDuplicates: true,
            });
            const ids = chunk.map(row => row.id);
            const queueIds = chunk.map(row => row.customsId?.trim()).filter((value): value is string => !!value);
            if (queueIds.length) {
                await tx.backgroundSyncDetail.deleteMany({ where: { companyId, guid: { in: queueIds } } });
            }
            count += (await tx.declaration.deleteMany({ where: { companyId, id: { in: ids } } })).count;
        }
        return { count, found: true };
    }, { isolationLevel: 'ReadCommitted', timeout: 60_000 });
}
