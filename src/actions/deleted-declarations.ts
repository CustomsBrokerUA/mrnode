'use server';

import { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { localAliasRestoreFilter } from '@/lib/local-alias-mutation-guard';
import { requireActiveCompanyAccess, requireActiveCompanyFullAccess } from '@/lib/company-access';
import { lockDeclarationChanges } from '@/lib/deleted-declarations';
import { getRestoreFilterDates, parseRestoreFilter, RESTORABLE_MRN, restoreAgeFloor, type RestoreFilter } from '@/lib/declaration-restore-policy';

const PAGE = 50;
const ROLES = ['OWNER', 'MEMBER'] as const;
const KEY = /^[\w-]{1,128}$/;
const defaultFilter: RestoreFilter = { basis: 'deleted' };

// Prisma DateTime columns store UTC in TIMESTAMP without time zone. Raw
// operations must not implicitly cast our instant with the DB host timezone.
const utcTimestamp = (date: Date) => Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

function optimizedFilter(filter: RestoreFilter) {
    const { start, end } = getRestoreFilterDates(filter);
    const key = filter.basis === 'archive' ? Prisma.sql`d."archiveDate"` : Prisma.sql`d."deletedAt"`;
    return {
        optional: { ...(start ? { gte: start } : {}), ...(end ? { lt: end } : {}) },
        sql: Prisma.sql`${start ? Prisma.sql` AND ${key} >= ${utcTimestamp(start)}` : Prisma.empty}${end ? Prisma.sql` AND ${key} < ${utcTimestamp(end)}` : Prisma.empty}`,
    };
}

type JobState = 'queued' | 'running' | 'failed' | 'restored';
const validStatus = (value: string): value is JobState => ['queued', 'running', 'failed', 'restored'].includes(value);

export async function listDeletedDeclarations(cursor?: string, requestedFilter?: RestoreFilter) {
    try {
        const access = await requireActiveCompanyAccess();
        if (!access.success || !access.companyId || !access.role) return { success: false as const, error: 'Немає доступу до цієї компанії.' };
        if (access.role === 'VIEWER') return { success: true as const, items: [], canRestore: false, nextCursor: null, totalCount: 0, eligibleCount: 0, recentRestores: [] };
        const filter = requestedFilter === undefined ? defaultFilter : parseRestoreFilter(requestedFilter);
        if (!filter) return { success: false as const, error: 'Перевірте дати: початок має бути не пізніше за кінець.' };
        const companyId = access.companyId;
        const now = new Date();
        const ageFloor = restoreAgeFloor(now);
        const { optional, sql } = optimizedFilter(filter);
        let after: { id: string; deletedAt: Date } | null = null;
        if (cursor) {
            if (typeof cursor !== 'string' || !/^[A-Za-z0-9_-]{1,400}$/.test(cursor)) return { success: false as const, error: 'Невірна сторінка списку.' };
            try {
                const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
                const deletedAt = new Date(v.at);
                if (typeof v.id !== 'string' || !KEY.test(v.id) || !Number.isFinite(deletedAt.getTime())) throw new Error('invalid cursor');
                after = { id: v.id, deletedAt };
            } catch { return { success: false as const, error: 'Невірна сторінка списку.' }; }
        }
        const field = filter.basis === 'archive' ? 'archiveDate' : 'deletedAt';
        const scope = { companyId, [field]: optional };
        const [rows, totals, recentRows] = await Promise.all([
            db.deletedDeclaration.findMany({
                where: { ...scope, ...(after ? { OR: [
                    { deletedAt: { lt: after.deletedAt } }, { deletedAt: after.deletedAt, id: { lt: after.id } },
                ] } : {}) },
                orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }], take: PAGE + 1,
                select: { id: true, mrn: true, deletedAt: true, archiveDate: true },
            }),
            db.$queryRaw<{ total: bigint; eligible: bigint }[]>(Prisma.sql`
                SELECT count(*) AS total, count(*) FILTER (WHERE d."archiveDate" >= ${utcTimestamp(ageFloor)}
                    AND d."mrn" ~ '^[A-Z0-9]{18}$') AS eligible
                FROM "DeletedDeclaration" d WHERE d."companyId" = ${companyId} ${sql}
            `),
            db.declarationRestoreJob.findMany({
                where: { companyId }, take: 25, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
                select: { id: true, mrn: true, status: true, updatedAt: true, lastError: true },
            }),
        ]);
        const page = rows.slice(0, PAGE);
        const statuses = page.length ? await db.declarationRestoreJob.findMany({
            where: { companyId, deletionId: { in: page.map(x => x.id) } },
            select: { deletionId: true, status: true, lastError: true },
        }) : [];
        const byDeletion = new Map(statuses.map(x => [x.deletionId, x]));
        return {
            success: true as const, canRestore: true,
            items: page.map(({ id, mrn, deletedAt, archiveDate }) => {
                const job = byDeletion.get(id);
                const eligible = !!mrn && RESTORABLE_MRN.test(mrn) && archiveDate >= ageFloor;
                const state: 'queued' | 'running' | 'failed' | null =
                    job?.status === 'queued' || job?.status === 'running' || job?.status === 'failed' ? job.status : null;
                return { id, mrn, deletedAt: deletedAt.toISOString(), archiveDate: archiveDate.toISOString(), eligible,
                    unavailableReason: eligible ? null : archiveDate < ageFloor ? 'Понад 3 роки від дати оформлення.' : 'Немає дійсного номера МД.',
                    restoreState: state,
                    restoreMessage: job?.lastError ?? null };
            }),
            eligibleCount: Number(totals[0]?.eligible ?? 0),
            totalCount: Number(totals[0]?.total ?? 0),
            nextCursor: rows.length > PAGE ? Buffer.from(JSON.stringify({ id: page.at(-1)!.id, at: page.at(-1)!.deletedAt.toISOString() })).toString('base64url') : null,
            recentRestores: recentRows.flatMap(row => validStatus(row.status) ? [{
                id: row.id, mrn: row.mrn, status: row.status, updatedAt: row.updatedAt.toISOString(), message: row.lastError,
            }] : []),
        };
    } catch {
        return { success: false as const, error: 'Не вдалося завантажити список видалених декларацій.' };
    }
}

export async function queueDeletedDeclarationRestores(selection: { ids: string[] } | { filter: RestoreFilter }) {
    try {
        if (!selection || typeof selection !== 'object' || ('ids' in selection) === ('filter' in selection)) {
            return { success: false as const, error: 'Виберіть декларації або період.' };
        }
        const ids = 'ids' in selection ? selection.ids : undefined;
        const filter = 'filter' in selection ? parseRestoreFilter(selection.filter) : undefined;
        if (('ids' in selection && (!Array.isArray(ids) || ids.length === 0 || ids.length > 20_000 ||
            ids.some(id => typeof id !== 'string' || !KEY.test(id)))) || ('filter' in selection && !filter)) {
            return { success: false as const, error: 'Перевірте записи або вкажіть період. Для дуже великого списку виберіть усі за період.' };
        }

        const session = await auth();
        if (!session?.user || session.user.email === 'test@gmail.com') {
            return { success: false as const, error: 'Відновлення доступне лише у вашій компанії.' };
        }
        const userId = session.user.id ?? (session.user.email ? (await db.user.findUnique({ where: { email: session.user.email }, select: { id: true } }))?.id : undefined);
        const access = await requireActiveCompanyFullAccess({ roles: [...ROLES], requireToken: true });
        if (!userId || !access.success || !access.companyId || !access.customsToken) {
            return { success: false as const, error: access.error || 'Перевірте доступ і токен компанії.' };
        }
        const companyId = access.companyId;
        const scope = ids ? Prisma.sql` AND d."id" = ANY(ARRAY[${Prisma.join([...new Set(ids)])}]::text[])` : optimizedFilter(filter!).sql;
        const now = new Date();
        const ageFloor = restoreAgeFloor(now);
        const result = await db.$transaction(async tx => {
            await lockDeclarationChanges(tx, companyId);
            const allowed = await tx.userCompany.count({ where: {
                companyId, userId, isActive: true, role: { in: [...ROLES] }, user: { activeCompanyId: companyId },
                company: { isActive: true, deletedAt: null, customsToken: access.customsToken },
            } });
            if (!allowed) return null;
            return (await tx.$queryRaw<{ eligible: bigint; queued: bigint }[]>(Prisma.sql`
                WITH candidates AS MATERIALIZED (
                    SELECT d."id", d."mrn" FROM "DeletedDeclaration" d
                    WHERE d."companyId" = ${companyId} AND d."archiveDate" >= ${utcTimestamp(ageFloor)}
                        AND d."mrn" ~ '^[A-Z0-9]{18}$' ${scope} ${localAliasRestoreFilter(companyId)}
                ), queued AS (
                    INSERT INTO "DeclarationRestoreJob" ("id","companyId","deletionId","requestedBy","mrn","status","notBefore","attempts","createdAt","updatedAt")
                    SELECT gen_random_uuid()::text, ${companyId}, c."id", ${userId}, c."mrn", 'queued', ${utcTimestamp(now)}, 0, ${utcTimestamp(now)}, ${utcTimestamp(now)} FROM candidates c
                    ON CONFLICT ("deletionId") DO UPDATE SET "status"='queued', "requestedBy"=EXCLUDED."requestedBy",
                        "notBefore"=EXCLUDED."notBefore", "attempts"=0, "leaseId"=NULL, "leaseUntil"=NULL,
                        "lastError"=NULL, "finishedAt"=NULL, "updatedAt"=EXCLUDED."updatedAt"
                    WHERE "DeclarationRestoreJob"."companyId"=EXCLUDED."companyId" AND "DeclarationRestoreJob"."status"='failed'
                    RETURNING "id"
                )
                SELECT (SELECT count(*) FROM candidates) AS eligible, (SELECT count(*) FROM queued) AS queued
            `))[0];
        }, { isolationLevel: 'ReadCommitted', timeout: 30_000 });
        if (!result) return { success: false as const, error: 'Доступ або активна компанія змінилися.' };
        const queued = Number(result.queued), alreadyQueued = Number(result.eligible) - queued;
        if (!queued && !alreadyQueued) return { success: false as const, error: 'За цим вибором немає доступних для відновлення декларацій.' };
        return { success: true as const, queued, alreadyQueued };
    } catch {
        return { success: false as const, error: 'Не вдалося додати декларації до черги. Спробуйте пізніше.' };
    }
}
