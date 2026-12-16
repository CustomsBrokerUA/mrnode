'use server';

import { archiveVisibleSql } from "@/lib/archive-visibility";
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { getOverviewScope } from '@/lib/overview-access';
import { readLocalAliasHiddenIds } from '@/lib/local-alias-read-pilot';
import { overviewCanonicalSelection } from '@/lib/multi-company-archive';
import { currentOverviewDay, isOverviewRange, parseOverviewDay, type OverviewDay, type OverviewRange, type OverviewSnapshot } from '@/lib/pilot-overview-model';
import { readOverviewPayments } from '@/lib/pilot-overview-payments';

const PAGE_SIZE = 12;
const PAYMENT_BATCH = 30;
const PAYMENT_LIMIT = 5000;
const PAYMENT_TIME_LIMIT_MS = 12_000;

type Scope = NonNullable<Awaited<ReturnType<typeof getOverviewScope>>>;
export type ScopedOverviewSnapshot = OverviewSnapshot & {
    contextId: string;
    hasMultipleCompanies: boolean;
    companyIds: string[];
    companies: { id: string; name: string }[];
    canSelectCompanies: boolean;
};

// Recheck the entire selection inside every SQL data read. Only the legacy pilot uses the header.
// Reject a disappearing selection as a whole rather than quietly rendering a different company.
function authorization(scope: Scope) {
    return Prisma.sql`${scope.legacyCompanyId ? Prisma.sql`EXISTS (
        SELECT 1 FROM "User" u
        JOIN "UserCompany" uc ON uc."userId" = u."id" AND uc."companyId" = u."activeCompanyId"
        JOIN "Company" c ON c."id" = uc."companyId"
        WHERE u."id" = ${scope.userId} AND u."activeCompanyId" = ${scope.legacyCompanyId}
            AND uc."isActive" AND c."isActive" AND c."deletedAt" IS NULL
    ) AND ` : Prisma.empty}${scope.companyIds.length} = (
        SELECT count(*) FROM "UserCompany" uc
        JOIN "Company" c ON c."id" = uc."companyId"
        WHERE uc."userId" = ${scope.userId} AND c."id" = ANY(${scope.companyIds}::text[])
            AND uc."isActive" AND c."isActive" AND c."deletedAt" IS NULL
    )`;
}
const useCompletionDates = () => process.env.MRNODE_OVERVIEW_COMPLETION_DATES_ENABLED === "1";

function overviewSelection(scope: Scope, completionDates: boolean, fixtureExcluded?: string[]) {
    const guard = authorization(scope);
    if (scope.companyIds.length > 1) return overviewCanonicalSelection({...scope, activeCompanyId: scope.legacyCompanyId ?? '', showEeDeclarations: false, localAliasExcluded:fixtureExcluded}, guard, completionDates);
    return Prisma.sql`
        WITH selected AS (
            SELECT d."id", d."mrn", d."customsId", d."date", s."registeredDate",
                s."declarationType", s."customsValue", s."invoiceValueUah"
                ${completionDates ? Prisma.sql`, s."customsCompletedAt"` : Prisma.empty}
            FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d."id"
            WHERE d."companyId" = ${scope.companyIds[0]} AND d."status" = 'CLEARED'
                ${fixtureExcluded ? Prisma.sql`AND NOT (d.id = ANY(${fixtureExcluded}::text[]))` : Prisma.empty}
                AND ${archiveVisibleSql(Prisma.sql`d."mrn"`, Prisma.sql`s."declarationType"`)}
                AND (d."companyId" = ANY(${scope.showEeCompanyIds}::text[]) OR right(trim(coalesce(s."declarationType", '')), 2) <> 'ЕЕ')
                AND (${guard})
        )`;
}
// The completion cache stores Kyiv clock digits in a timezone-free timestamp.
const overviewDate = (completionDates: boolean) => completionDates
    ? Prisma.sql`"customsCompletedAt"` : Prisma.sql`coalesce("registeredDate", "date")`;
function rangeBounds(r: OverviewRange, date: Prisma.Sql) {
    return Prisma.sql`${date}::date BETWEEN ${r.from}::date AND ${r.to}::date`;
}

// Only strong saved shapes enter the first two buckets. Do not infer evidence
// from another MRN, inaccessible company, or a merely present summary row.
// In JSON envelopes line breaks and tabs in the XML header are escaped.
// Recognize those escapes only inside the detail string, at XML boundaries.
const rawXmlSpace = '[[:space:]]*';
const jsonXmlSpace = String.raw`([[:space:]]|\\[rnt]|\\u000[9aAdD])*`;
const ccdRoot = (space: string, boundary: string) =>
    `${space}<(\\?xml[[:space:]][^>]*>${space}<)?([[:alnum:]_.-]+:)?ccd${boundary}`;
const detailXml = Prisma.sql`(d."xmlData" ~ ${'^' + ccdRoot(rawXmlSpace, '([[:space:]]|>)')}
    OR d."xmlData" ~ ${'"data61_1"[[:space:]]*:[[:space:]]*"' +
        ccdRoot(jsonXmlSpace, String.raw`([[:space:]]|>|\\[rnt]|\\u000[9aAdD])`)})`;

const listOnly = Prisma.sql`(d."xmlData" IS NULL OR d."xmlData" ~ '^[[:space:]]*$'
    OR (d."xmlData" ~ ${'^[[:space:]]*[{][[:space:]]*"data60_1"[[:space:]]*:[[:space:]]*[{]'}
        AND d."xmlData" !~ ${'"data61_1"[[:space:]]*:'}))`;

async function readCompletionNotice(access: Scope, fixtureExcluded?: string[]) {
    const rows = await db.$queryRaw<[{ missingDetail: number; storedDetail: number; uncertain: number }]>(Prisma.sql`
        ${overviewSelection(access, true, fixtureExcluded)},
        ambiguous_guid AS MATERIALIZED (
            SELECT "companyId", lower("customsId") AS guid FROM "Declaration"
            WHERE "companyId" = ANY(${access.companyIds}::text[]) AND "customsId" IS NOT NULL
              AND (${authorization(access)})
            GROUP BY "companyId", lower("customsId") HAVING count(*)>1
        ), confirmed_twins AS MATERIALIZED (
            SELECT DISTINCT d."companyId", a.guid, upper(trim(d.mrn)) AS mrn
            FROM ambiguous_guid a JOIN "Declaration" d ON d."companyId"=a."companyId" AND lower(d."customsId")=a.guid
            JOIN "DeclarationSummary" s ON s."declarationId"=d.id
            WHERE d.status='CLEARED' AND nullif(trim(d.mrn),'') IS NOT NULL
                AND s."customsCompletedAt" IS NOT NULL AND ${detailXml}
                AND (d."companyId" = ANY(${access.showEeCompanyIds}::text[]) OR right(trim(coalesce(s."declarationType",'')),2)<>'ЕЕ')
        ), classified AS (
            SELECT d.id, d."companyId", a.guid, nullif(upper(trim(d.mrn)),'') AS mrn,
                CASE
                WHEN ${detailXml} THEN 2
                WHEN a.guid IS NOT NULL THEN 1
                WHEN ${listOnly} THEN 0
                ELSE 1 END AS shape
            FROM selected picked JOIN "Declaration" d ON d.id = picked.id
            LEFT JOIN ambiguous_guid a ON a."companyId"=d."companyId" AND a.guid=lower(d."customsId")
            LEFT JOIN confirmed_twins t ON t."companyId"=d."companyId" AND t.guid=a.guid AND t.mrn=upper(trim(d.mrn))
            WHERE picked."customsCompletedAt" IS NULL AND (t.guid IS NULL OR NOT ${listOnly}) AND (${authorization(access)})
        ), notice_items AS (
            SELECT max(shape) AS shape FROM classified
            GROUP BY "companyId", guid, mrn, CASE WHEN guid IS NULL OR mrn IS NULL THEN id END
        )
        SELECT count(*) FILTER (WHERE shape=0)::int AS "missingDetail",
            count(*) FILTER (WHERE shape=2)::int AS "storedDetail",
            count(*) FILTER (WHERE shape=1)::int AS "uncertain"
        FROM notice_items
    `);
    return rows[0] ?? null;
}

export async function getPilotOverview(selection?: unknown, expectedActive?: unknown): Promise<ScopedOverviewSnapshot | null> {
    const access = await getOverviewScope(selection, expectedActive);
    if (!access) return null;
    const today = currentOverviewDay();
    const completionDates = useCompletionDates();
    if (!access.companyIds.length) return {
        contextId: access.contextId, companyIds: [], companies: [], canSelectCompanies: true,
        hasMultipleCompanies: access.hasMultipleCompanies, today, firstDay: null, days: [], verified: [],
        completionDates, lastCheckedAt: null,
    };
    const fixtureExcluded = await readLocalAliasHiddenIds(access.email,access.companyIds);
    const date = overviewDate(completionDates);
    const [groups, coverage, status, completionNotice] = await Promise.all([
        db.$queryRaw<Array<Omit<OverviewDay, 'day'> & { day: string | null }>>(Prisma.sql`
            ${overviewSelection(access, completionDates, fixtureExcluded)}
            SELECT to_char(${date}::date, 'YYYY-MM-DD') AS day,
                count(*)::int AS count,
                count(*) FILTER (WHERE upper(left(trim("declarationType"),2)) IN ('ІМ','IM'))::int AS imports,
                count(*) FILTER (WHERE upper(left(trim("declarationType"),2)) IN ('ЕК','EK','EX'))::int AS exports,
                coalesce(sum("customsValue"),0)::float8 AS customs,
                coalesce(sum("invoiceValueUah"),0)::float8 AS invoice,
                count("customsValue")::int AS "customsKnown"
            FROM selected WHERE (${date}::date BETWEEN DATE '1900-01-01' AND ${today}::date)
                ${completionDates ? Prisma.sql`OR ${date} IS NULL` : Prisma.empty}
            GROUP BY 1 ORDER BY 1
        `),
        // Submission-day checks do not prove coverage of completion days.
        completionDates ? Promise.resolve([]) : db.$queryRaw<{ day: string }[]>(Prisma.sql`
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
        process.env.MRNODE_OVERVIEW_DETAIL_NOTICE_ENABLED === '1'
            ? readCompletionNotice(access, fixtureExcluded).catch(() => null) : Promise.resolve(null),
    ]);
    if (!status[0]?.allowed) return null;
    const data = groups.filter((row): row is OverviewDay => row.day !== null);
    const undatedCompleted = groups.find(row => row.day === null)?.count ?? 0;
    return { contextId: access.contextId, hasMultipleCompanies: access.hasMultipleCompanies, companyIds: access.companyIds, companies: access.companies,
        canSelectCompanies: access.rollout, today, firstDay: data[0]?.day ?? null, days: data,
        ...(completionDates ? { completionDates, undatedCompleted } : {}),
        ...(completionNotice ? { completionNotice } : {}),
        verified: coverage.map(row => row.day).filter(day => !!parseOverviewDay(day)),
        lastCheckedAt: status[0].lastCheckedAt?.toISOString() ?? null };
}

type StoredRow = { id: string; number: string | null; day: string; type: string | null; customs: number | null };
export async function getPilotOverviewDeclarations(range: unknown, page: unknown, companyId: unknown, selection: unknown) {
    if (!Array.isArray(selection) || typeof companyId !== 'string' || !isOverviewRange(range, currentOverviewDay()) ||
        typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 50_000) return null;
    const access = await getOverviewScope(selection, companyId);
    if (!access) return null;
    const completionDates = useCompletionDates();
    const fixtureExcluded = await readLocalAliasHiddenIds(access.email,access.companyIds);
    const date = overviewDate(completionDates);
    const result = await db.$queryRaw<{ rows: StoredRow[]; total: number; allowed: boolean }[]>(Prisma.sql`
        ${overviewSelection(access, completionDates, fixtureExcluded)},
        matching AS (
            SELECT "id", coalesce("mrn","customsId") AS number, ${date} AS date,
                to_char(${date}::date,'YYYY-MM-DD') AS day,
                "declarationType" AS type, "customsValue"::float8 AS customs
            FROM selected WHERE ${rangeBounds(range, date)}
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
    const completionDates = useCompletionDates();
    const fixtureExcluded = await readLocalAliasHiddenIds(access.email,access.companyIds);
    const date = overviewDate(completionDates);
    // Resolve winners only once; hydrate raw details from their IDs in bounded batches.
    const result = await db.$queryRaw<{ allowed: boolean; ids: { id:string;day:string }[] }[]>(Prisma.sql`
        ${overviewSelection(access, completionDates, fixtureExcluded)},
        matching AS (
            SELECT "id", to_char(${date}::date, 'YYYY-MM-DD') AS day
            FROM selected WHERE ${rangeBounds(range, date)} ORDER BY "id" LIMIT ${PAYMENT_LIMIT+1}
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
