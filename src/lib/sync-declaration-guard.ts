import 'server-only';

import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { findDeletedDeclaration, lockDeclarationChanges } from '@/lib/deleted-declarations';

type Identity = { customsId?: string | null; mrn?: string | null };

export function syncedDeclarationIdentity(customsId: unknown, mrn: unknown) {
    const normalized = (value: unknown) => typeof value === 'string' || typeof value === 'number'
        ? String(value).trim() || null : null;
    return { customsId: normalized(customsId), mrn: normalized(mrn) };
}

// ReadCommitted gives the exclusion lookup a fresh snapshot after a lock wait.
export function writeSyncedDeclaration<T>(
    companyId: string, ids: Identity, write: (tx: Prisma.TransactionClient) => Promise<T>,
) {
    return db.$transaction(async tx => {
        await lockDeclarationChanges(tx, companyId);
        if (await findDeletedDeclaration(tx, companyId, ids)) return { applied: false as const };
        return { applied: true as const, value: await write(tx) };
    }, { isolationLevel: 'ReadCommitted' });
}
