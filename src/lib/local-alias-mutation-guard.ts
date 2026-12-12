import type { Prisma as PrismaTypes } from '@prisma/client';
import { Prisma } from '@prisma/client';

type Query = Pick<PrismaTypes.TransactionClient, '$queryRaw'>;

// Local integration prototype only. Never instantiate the experimental query
// against the production database or any non-loopback target.
export function localAliasMutationGuardEnabled() {
    if (process.env.NODE_ENV !== 'test' || process.env.MRNODE_LOCAL_ALIAS_MUTATION_GUARD !== '1') return false;
    try {
        const db = new URL(process.env.DATABASE_URL ?? '');
        return ['postgresql:', 'postgres:'].includes(db.protocol) && db.hostname === '127.0.0.1' &&
            db.pathname === '/mrnode_duplicate_dry_run' && !db.search && !db.hash;
    } catch { return false; }
}
export const aliasLedgerWriteGuardEnabled=()=>localAliasMutationGuardEnabled() || process.env.MRNODE_HISTORICAL_ALIAS_LEDGER_READY==='1';
export const aliasMutationBlocked = 'Ця декларація пов’язана з іншим записом. Архів не змінено.';

export async function touchesLocalAliasGroup(tx: Query, companyId: string, ids: string[]) {
    if (!aliasLedgerWriteGuardEnabled() || !ids.length) return false;
    return Boolean((await tx.$queryRaw<{ present: boolean }[]>`
        SELECT EXISTS (
            SELECT 1 FROM "DeclarationAliasLedger" a
            WHERE a."companyId" = ${companyId} AND a."declarationId" = ANY(${ids}::text[])
        ) AS present
    `)[0]?.present);
}

function linkedArchiveRefs(companyId: string, mrn: PrismaTypes.Sql, guid: PrismaTypes.Sql) {
    return Prisma.sql`
        SELECT 1 FROM "DeclarationAliasLedger" a
        JOIN "Declaration" l ON l."companyId" = a."companyId" AND l."id" = a."declarationId"
        WHERE a."companyId" = ${companyId}
          AND (
            upper(trim(l."mrn")) = nullif(upper(trim(${mrn}::text)), '')
            OR lower(trim(l."customsId")) = nullif(lower(trim(${guid}::text)), '')
          )`;
}

// Scoped SQL fragment for the existing restore queue INSERT/SELECT (alias d).
export function localAliasRestoreFilter(companyId: string) {
    if (!aliasLedgerWriteGuardEnabled()) return Prisma.empty;
    return Prisma.sql` AND NOT EXISTS (${linkedArchiveRefs(companyId,Prisma.sql`d."mrn"`,Prisma.sql`d."customsId"`)})`;
}

export async function conflictsWithLocalAliasRestore(tx: Query, companyId: string, refs: { mrn: string | null; customsId: string | null }) {
    if (!aliasLedgerWriteGuardEnabled()) return false;
    return Boolean((await tx.$queryRaw<{ present: boolean }[]>`
        SELECT EXISTS (${linkedArchiveRefs(companyId,Prisma.sql`${refs.mrn}`,Prisma.sql`${refs.customsId}`)}) AS present
    `)[0]?.present);
}

// Only for an already confirmed whole-company purge in the SAME transaction,
// after authorization and the existing declaration lock. Never for date ranges.
export async function detachLocalAliasesForWholeCompany(
    tx: Pick<PrismaTypes.TransactionClient, '$executeRaw'>, companyId: string,
) {
    if (!aliasLedgerWriteGuardEnabled()) return;
    await tx.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId" = ${companyId} AND "isAlias"`;
    await tx.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId" = ${companyId} AND NOT "isAlias"`;
}
