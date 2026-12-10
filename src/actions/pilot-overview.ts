'use server';

import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { getOverviewScope } from '@/lib/overview-access';
import { overviewCanonicalSelection } from '@/lib/multi-company-archive';
import { currentOverviewDay, isOverviewRange, parseOverviewDay, type OverviewDay, type OverviewRange, type OverviewSnapshot } from '@/lib/pilot-overview-model';
import { readOverviewPayments } from '@/lib/pilot-overview-payments';

const PAGE_SIZE = 12;
const PAYMENT_BATCH = 30;
const PAYMENT_LIMIT = 5000;
const PAYMENT_TIME_LIMIT_MS = 12_000;

type Scope = NonNullable<Awaited<ReturnType<typeof getOverviewScope>>>;
export type ScopedOverviewSnapshot = OverviewSnapshot & {
    companyId: string;
    companyIds: string[];
    companies: { id: string; name: string }[];
    canSelectCompanies: boolean;
};

// Recheck the entire selection and the expected active company inside every SQL data read.
// Reject a disappearing selection as a whole rather than quietly rendering a different company.
function authorization(scope: Scope) {
    return Prisma.sql`EXISTS (
        SELECT 1 FROM "User" u
        JOIN "UserCompany" uc ON uc."userId" = u."id" AND uc."companyId" = u."activeCompanyId"
        JOIN "Company" c ON c."id" = uc."companyId"
        WHERE u."id" = ${scope.userId} AND u."activeCompanyId" = ${scope.activeCompanyId}
            AND uc."isActive" AND c."isActive" AND c."deletedAt" IS NULL
    ) AND ${scope.companyIds.length} = (
        SELECT count(*) FROM "UserCompany" uc
        JOIN "Company" c ON c."id" = uc."companyId"
        WHERE uc."userId" = ${scope.userId} AND c."id" = ANY(${scope.companyIds}::text[])
            AND uc."isActive" AND c."isActive" AND c."deletedAt" IS NULL
    )`;
}
function overviewSelection(scope: Scope) {
    const guard = authorization(scope);
    if (scope.companyIds.length > 1) return overviewCanonicalSelection(scope, guard);
    return Prisma.sql`
        WITH selected AS (
            SELECT d."id", d."mrn", d."customsId", d."date", s."registeredDate",
                s."declarationType", s."customsValue", s."invoiceValueUah"
            FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d."id"
            WHERE d."companyId" = ${scope.companyIds[0]} AND d."status" = 'CLEARED'
                AND (${scope.showEeDeclarations} OR right(trim(coalesce(s."declarationType", '')), 2) <> 'ЕЕ')
                AND (${guard})
        )`;
}
// Registration provides the day for the selected winning record, with the stored date as fallback.
const overviewDate = Prisma.sql`coalesce("registeredDate", "date")`;
function rangeBounds(r: OverviewRange) {
    return Prisma.sql`${overviewDate}::date BETWEEN ${r.from}::date AND ${r.to}::date`;
}

export async function getPilotOverview(selection?: unknown, expectedActive?: unknown): Promise<ScopedOverviewSnapshot | null> {
    const access = await getOverviewScope(selection, expectedActive);
    if (!access) return null;
    const today = currentOverviewDay();
    const [data, coverage, status] = await Promise.all([
        db.$queryRaw<OverviewDay[]>(Prisma.sql`
            ${overviewSelection(access)}
            SELECT to_char(${overviewDate}::date, 'YYYY-MM-DD') AS day,
                count(*)::int AS count,
                count(*) FILTER (WHERE upper(left(trim("declarationType"),2)) IN ('ІМ','IM'))::int AS imports,
                count(*) FILTER (WHERE upper(left(trim("declarationType"),2)) IN ('ЕК','EK','EX'))::int AS exports,
                coalesce(sum("customsValue"),0)::float8 AS customs,
                coalesce(sum("invoiceValueUah"),0)::float8 AS invoice,
                count("customsValue")::int AS "customsKnown"
            FROM selected WHERE ${overviewDate}::date BETWEEN DATE '1900-01-01' AND ${today}::date
            GROUP BY 1 ORDER BY 1
        `),
        db.$queryRaw<{ day: string }[]>(Prisma.sql`
            SELECT "day" FROM "BackgroundSyncDay"
            WHERE "companyId" = ANY(${access.companyIds}::text[]) AND "closed" AND "verifiedAt" IS NOT NULL
                AND "day" <= ${today} AND (${authorization(access)})
            GROUP BY "day" HAVING count(*) = ${access.companyIds.length}
            ORDER BY "day"
        `),
        db.$queryRaw<{ allowed: boolean; lastCheckedAt: Date | null }[]>(Prisma.sql`
            SELECT (${authorization(access)}) AS allowed,
                CASE WHEN count("lastCompletedAt") = ${access.companyIds.length}
                    THEN min("lastCompletedAt") END AS "lastCheckedAt"
            FROM "BackgroundSyncState"
            WHERE "companyId" = ANY(${access.companyIds}::text[]) AND (${authorization(access)})
        `),
    ]);
    if (!status[0]?.allowed) return null;
    return { companyId: access.activeCompanyId, companyIds: access.companyIds, companies: access.companies,
        canSelectCompanies: access.rollout, today, firstDay: data[0]?.day ?? null, days: data,
        verified: coverage.map(row => row.day).filter(day => !!parseOverviewDay(day)),
        lastCheckedAt: status[0].lastCheckedAt?.toISOString() ?? null };
}

type StoredRow = { id: string; number: string | null; day: string; type: string | null; customs: number | null };
export async function getPilotOverviewDeclarations(range: unknown, page: unknown, companyId: unknown, selection: unknown) {
    if (!Array.isArray(selection) || typeof companyId !== 'string' || !isOverviewRange(range, currentOverviewDay()) ||
        typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 50_000) return null;
    const access = await getOverviewScope(selection, companyId);
    if (!access) return null;
    const result = await db.$queryRaw<{ rows: StoredRow[]; total: number; allowed: boolean }[]>(Prisma.sql`
        ${overviewSelection(access)},
        matching AS (
            SELECT "id", coalesce("mrn","customsId") AS number, ${overviewDate} AS date,
                to_char(${overviewDate}::date,'YYYY-MM-DD') AS day,
                "declarationType" AS type, "customsValue"::float8 AS customs
            FROM selected WHERE ${rangeBounds(range)}
        ),
        paged AS (
            SELECT * FROM matching ORDER BY date DESC, id ASC LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
        )
        SELECT (${authorization(access)}) AS allowed, (SELECT count(*)::int FROM matching) AS total,
            coalesce((SELECT jsonb_agg(to_jsonb(paged) - 'date' ORDER BY date DESC, id ASC) FROM paged), '[]'::jsonb) AS rows
    `);
    return result[0]?.allowed ? { rows: result[0].rows, total: result[0].total, pageSize: PAGE_SIZE } : null;
}

type PaymentSuccess={ ok:true; values:Array<{code:string;cents:number}>; days:Array<{day:string;cents:number;complete:boolean}>; scanned:number; incomplete:number };
type PaymentResult=PaymentSuccess|{ok:false;reason:'unavailable'|'narrow'};
export async function getPilotOverviewPayments(range: unknown, companyId: unknown, selection: unknown): Promise<PaymentResult> {
    if (!Array.isArray(selection) || typeof companyId !== 'string' || !isOverviewRange(range,currentOverviewDay())) return {ok:false,reason:'unavailable'};
    const access = await getOverviewScope(selection, companyId);
    if (!access) return {ok:false,reason:'unavailable'};
    const since = Date.now();
    // Resolve winners only once; hydrate raw details from their IDs in bounded batches.
    const result = await db.$queryRaw<{ allowed: boolean; ids: { id:string;day:string }[] }[]>(Prisma.sql`
        ${overviewSelection(access)},
        matching AS (
            SELECT "id", to_char(${overviewDate}::date, 'YYYY-MM-DD') AS day
            FROM selected WHERE ${rangeBounds(range)} ORDER BY "id" LIMIT ${PAYMENT_LIMIT+1}
        )
        SELECT (${authorization(access)}) AS allowed,
            coalesce((SELECT jsonb_agg(to_jsonb(matching)) FROM matching), '[]'::jsonb) AS ids
    `);
    if (!result[0]?.allowed) return {ok:false,reason:'unavailable'};
    const ids = result[0].ids;
    if (ids.length > PAYMENT_LIMIT) return {ok:false,reason:'narrow'};
    let scanned = 0, incomplete = 0;
    const values = new Map<string,number>();
    const days = new Map<string,{day:string;cents:number;complete:boolean}>();
    for (let start = 0; start < ids.length; start += PAYMENT_BATCH) {
        if (Date.now()-since>PAYMENT_TIME_LIMIT_MS) return {ok:false,reason:'narrow'};
        const batch = ids.slice(start, start + PAYMENT_BATCH);
        const byId = new Map(batch.map(row => [row.id, row.day]));
        const rows = await db.$queryRaw<{ id:string;raw:string|null }[]>(Prisma.sql`
            SELECT d."id", d."xmlData" AS raw FROM "Declaration" d
            WHERE d."id" = ANY(${[...byId.keys()]}::text[]) AND d."companyId" = ANY(${access.companyIds}::text[])
                AND (${authorization(access)})
        `);
        if (rows.length !== batch.length) return {ok:false,reason:'unavailable'};
        for (const row of rows) {
            scanned++;
            const p = readOverviewPayments(row.raw);
            const dayKey = byId.get(row.id)!;
            const day = days.get(dayKey) ?? {day:dayKey,cents:0,complete:true};
            if (!p || p.incomplete) { day.complete = false; incomplete++; }
            if (p) for (const [code,cents] of Object.entries(p.values)) {
                values.set(code,(values.get(code) ?? 0)+cents);
                day.cents += cents;
            }
            days.set(dayKey,day);
        }
    }
    return {ok:true,values:[...values.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([code,cents])=>({code,cents})), days:[...days.values()], scanned, incomplete};
}
