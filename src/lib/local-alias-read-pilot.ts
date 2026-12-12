import { db } from '@/lib/db';
import { localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';

// Local rehearsal only. A batch may affect one company in a larger selection;
// authorization is checked for each company before reading any links.
export async function readLocalAliasHiddenIds(email: string, companyIds: readonly string[]): Promise<string[] | undefined> {
    const scope=[...new Set(companyIds)];
    if (!localAliasMutationGuardEnabled() || !scope.length || scope.length > 20) return undefined;
    const rows = await db.$queryRaw<{ id: string; companyId: string }[]>`
        WITH allowed AS (
            SELECT uc."companyId" FROM "User" u JOIN "UserCompany" uc ON uc."userId"=u.id
            JOIN "Company" c ON c.id=uc."companyId"
            WHERE u.email=${email} AND uc."isActive" AND uc."companyId"=ANY(${scope}::text[])
              AND c."isActive" AND c."deletedAt" IS NULL
        )
        SELECT a."declarationId" AS id, a."companyId" FROM "DeclarationAliasLedger" a
        JOIN allowed c USING ("companyId")
        WHERE a."isAlias" AND (SELECT count(*) FROM allowed)=${scope.length}
        ORDER BY a."declarationId" COLLATE "C" LIMIT 33
    `;
    return rows.length > 0 && rows.length <= 32 && new Set(rows.map(row=>row.companyId)).size===1
        ? rows.map(row => row.id) : undefined;
}
