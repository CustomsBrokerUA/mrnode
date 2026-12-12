import { Prisma } from '@prisma/client';

const pilotWindowMs=48 * 60 * 60 * 1000;
export type HistoricalAliasPilot = { companyCode: string; until: Date };

/** No default, global or unbounded launch. Both the setting and DB approval must agree. */
export function getHistoricalAliasPilot(now=new Date(), env:NodeJS.ProcessEnv=process.env):HistoricalAliasPilot|null {
    if (env.MRNODE_HISTORICAL_ALIAS_PILOT!=='1') return null;
    const companyCode=env.MRNODE_HISTORICAL_ALIAS_COMPANY_CODE;
    const raw=env.MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL;
    if (!companyCode || !/^(?:\d{8}|\d{10})$/.test(companyCode) || !raw || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(raw)) return null;
    const until=new Date(raw);
    const left=until.getTime()-now.getTime();
    return Number.isFinite(left) && left>0 && left<=pilotWindowMs &&
        until.toISOString()===raw.replace(/Z$/,'.000Z') ? {companyCode,until} : null;
}

/** SQL branch for table aliases c/uc. Both are supplied by the caller's authorized read. */
export function getHistoricalAliasReadPilot() {
    return process.env.MRNODE_HISTORICAL_ALIAS_LEDGER_READY==='1' ? getHistoricalAliasPilot() : null;
}

export function historicalAliasApprovedSql(pilot:HistoricalAliasPilot, forComments=false) {
    const company=forComments?Prisma.sql`co`:Prisma.sql`c`;
    return Prisma.sql`${company}.edrpou=${pilot.companyCode} AND EXISTS (
        SELECT 1 FROM "HistoricalAliasPilotControl" p
        WHERE p.id='current' AND p."companyId"=${company}.id AND p."expiresAt"=${pilot.until.toISOString()}::timestamptz
            AND p."expiresAt">CURRENT_TIMESTAMP AND p."stoppedAt" IS NULL
            AND p."ownerUserId"=uc."userId" AND uc.role='OWNER'
            AND p."pairCount"=(
                SELECT count(*) FROM "DeclarationAliasLedger" l
                WHERE l."companyId"=p."companyId" AND l."isAlias"
            )
    )`;
}
