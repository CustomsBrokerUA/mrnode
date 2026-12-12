import { Prisma } from '@prisma/client';
import { getHistoricalAliasReadPilot,historicalAliasApprovedSql } from '@/lib/historical-alias-pilot-policy';
import { archiveVisibleSql } from '@/lib/archive-visibility';
import { db } from '@/lib/db';
import { localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';

// Local rehearsal only. A batch may affect one company in a larger selection;
// authorization is checked for each company before reading any links.
export async function readLocalAliasHiddenIds(email: string, companyIds: readonly string[]): Promise<string[] | undefined> {
    const scope=[...new Set(companyIds)];
    // The maintenance guard must be installed before the scoped read path can run.
    const local=localAliasMutationGuardEnabled();
    const pilot=getHistoricalAliasReadPilot();
    if ((!local&&!pilot) || !scope.length || scope.length > 20) return undefined;
    const approve=local||!pilot?Prisma.sql`true`:historicalAliasApprovedSql(pilot);
    const rows = await db.$queryRaw<{ id: string; companyId: string }[]>`
        WITH allowed AS (
            SELECT uc."companyId", ${approve} AS "pilotApproved" FROM "User" u JOIN "UserCompany" uc ON uc."userId"=u.id
            JOIN "Company" c ON c.id=uc."companyId"
            WHERE u.email=${email} AND uc."isActive" AND uc."companyId"=ANY(${scope}::text[])
              AND c."isActive" AND c."deletedAt" IS NULL
        )
        SELECT a."declarationId" AS id, a."companyId" FROM "DeclarationAliasLedger" a
        JOIN allowed c USING ("companyId")
        WHERE a."isAlias" AND c."pilotApproved" AND (SELECT count(*) FROM allowed)=${scope.length}
        ORDER BY a."declarationId" COLLATE "C" LIMIT 33
    `;
    return rows.length > 0 && rows.length <= 32 && new Set(rows.map(row=>row.companyId)).size===1
        ? rows.map(row => row.id) : undefined;
}

// Old links resolve only through two existing rows in the same active company.
// Callers must keep their own, stricter (e.g. PDF eligibility) authorization.
export async function readLocalAliasTarget(
    id: string, user: { id?: string | null; email: string },
): Promise<{ id: string; companyId: string } | null> {
    const local=localAliasMutationGuardEnabled();
    const pilot=getHistoricalAliasReadPilot();
    if ((!local&&!pilot) || !user.id || !/^[\w-]{1,96}$/.test(id)) return null;
    const approve=local||!pilot?Prisma.sql`true`:historicalAliasApprovedSql(pilot);
    const rows=await db.$queryRaw<{ id: string; companyId: string }[]>`
        SELECT dst.id, dst."companyId" FROM "DeclarationAliasLedger" link
        JOIN "Declaration" src ON src.id=link."declarationId" AND src."companyId"=link."companyId"
        JOIN "Declaration" dst ON dst.id=link."canonicalId" AND dst."companyId"=link."companyId"
        LEFT JOIN "DeclarationSummary" srcs ON srcs."declarationId"=src.id
        LEFT JOIN "DeclarationSummary" dsts ON dsts."declarationId"=dst.id
        JOIN "Company" c ON c.id=link."companyId"
        JOIN "UserCompany" uc ON uc."companyId"=c.id
        JOIN "User" u ON u.id=uc."userId"
        WHERE src.id=${id} AND link."isAlias" AND c."isActive" AND c."deletedAt" IS NULL
          AND ${archiveVisibleSql(Prisma.sql`src."mrn"`,Prisma.sql`srcs."declarationType"`)}
          AND ${archiveVisibleSql(Prisma.sql`dst."mrn"`,Prisma.sql`dsts."declarationType"`)}
          AND ${approve} AND uc."isActive" AND uc.role IN ('OWNER','MEMBER','VIEWER') AND u.id=${user.id} AND u.email=${user.email}
    `;
    return rows[0] ?? null;
}
