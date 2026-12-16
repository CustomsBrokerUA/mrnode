import { Prisma } from '@prisma/client';
import { archiveVisibleSql } from './archive-visibility';
import { db } from './db';
import { getArchiveDayBound } from './report-periods';

export interface MultiCompanyArchiveScope {
    companyIds: string[];
    activeCompanyId: string;
    email: string;
    showEeDeclarations: boolean;
    localAliasExcluded?: string[];
    showEeCompanyIds?: string[];
}

export type MultiCompanyArchiveFilters = Partial<Record<
    'dateFrom' | 'dateTo' | 'customsOffice' | 'currency' | 'consignor' | 'consignee' |
    'representative' | 'carrier' | 'bank' | 'contractHolder' | 'hsCode' | 'declarationType' | 'searchTerm',
    string
>>;

type Period = { from?: Date; to?: Date; registeredOnly?: boolean };
const groupFields = {
    topConsignors: [Prisma.sql`"senderName"`, 'name'],
    topConsignees: [Prisma.sql`"recipientName"`, 'name'],
    topRepresentatives: [Prisma.sql`"representativeName"`, 'name'],
    topCarriers: [Prisma.sql`"carrierName"`, 'name'],
    topBanks: [Prisma.sql`"bankName"`, 'name'],
    topContractHolders: [Prisma.sql`"contractHolder"`, 'name'],
    topDeclarationTypes: [Prisma.sql`"declarationType"`, 'type'],
    topCustomsOffices: [Prisma.sql`"customsOffice"`, 'office'],
} as const;

const archiveParties = {
    customsOffice: Prisma.sql`ds."customsOffice"`, consignor: Prisma.sql`ds."senderName"`,
    consignee: Prisma.sql`ds."recipientName"`, representative: Prisma.sql`ds."representativeName"`,
    carrier: Prisma.sql`ds."carrierName"`, bank: Prisma.sql`ds."bankName"`,
    contractHolder: Prisma.sql`ds."contractHolder"`,
};

// LIKE treats underscores and percent signs as wildcards. They are literals in a user search.
const pattern = (value: string) => '%' + value.replace(/[\\%_]/g, '\\$&') + '%';

function periodFilter(column: Prisma.Sql, { from, to }: Period) {
    return Prisma.sql`(${Prisma.join([
        ...(from ? [Prisma.sql`${column} >= ${from}`] : []),
        ...(to ? [Prisma.sql`${column} <= ${to}`] : []),
    ], ' AND ')})`;
}

function selection(scope: MultiCompanyArchiveScope, filters: MultiCompanyArchiveFilters, period: Period, overviewGuard?: Prisma.Sql, completionDates = false, deduplicate = true) {
    const conditions = [
        Prisma.sql`d."companyId" = ANY(${scope.companyIds}::text[])`,
        Prisma.sql`c."deletedAt" IS NULL`,
        archiveVisibleSql(Prisma.sql`d."mrn"`, Prisma.sql`ds."declarationType"`),
        // Recheck the membership in the same snapshot used to produce IDs and totals.
        Prisma.sql`EXISTS (
            SELECT 1 FROM "UserCompany" uc JOIN "User" u ON u."id" = uc."userId"
            WHERE uc."companyId" = d."companyId" AND uc."isActive" AND u."email" = ${scope.email}
        )`,
    ];
    if (scope.localAliasExcluded?.length) conditions.push(Prisma.sql`NOT (d.id=ANY(${scope.localAliasExcluded}::text[]))`);
    if (overviewGuard) conditions.push(overviewGuard, Prisma.sql`d."status" = 'CLEARED'`);
    if (overviewGuard && scope.showEeCompanyIds) {
        conditions.push(Prisma.sql`(d."companyId" = ANY(${scope.showEeCompanyIds}::text[]) OR right(trim(coalesce(ds."declarationType", '')), 2) <> 'ЕЕ')`);
    } else if (!scope.showEeDeclarations && overviewGuard) {
        conditions.push(Prisma.sql`right(trim(coalesce(ds."declarationType", '')), 2) <> 'ЕЕ'`);
    } else if (!scope.showEeDeclarations) conditions.push(Prisma.sql`(ds."declarationType" IS NULL OR ds."declarationType" NOT LIKE ${'%ЕЕ'})`);
    if (period.from || period.to) {
        const registered = periodFilter(Prisma.sql`ds."registeredDate"`, period);
        conditions.push(period.registeredOnly ? registered
            : Prisma.sql`(${periodFilter(Prisma.sql`d."date"`, period)} OR ${registered})`);
    }
    for (const key of Object.keys(archiveParties) as (keyof typeof archiveParties)[]) {
        const value = filters[key];
        if (value) conditions.push(Prisma.sql`${archiveParties[key]} ILIKE ${pattern(value)}`);
    }
    if (filters.currency && filters.currency !== 'all')
        conditions.push(Prisma.sql`(ds."currency" = ${filters.currency} OR ds."invoiceCurrency" = ${filters.currency})`);
    const types = filters.declarationType?.split(',').map(s => s.trim()).filter(Boolean);
    if (types?.length) conditions.push(Prisma.sql`ds."declarationType" = ANY(${types}::text[])`);
    if (filters.hsCode) conditions.push(Prisma.sql`EXISTS (
        SELECT 1 FROM "DeclarationHsCode" h WHERE h."declarationId" = d."id" AND h."hsCode" ILIKE ${pattern(filters.hsCode)}
    )`);
    const search = filters.searchTerm?.trim();
    if (search) {
        const value = pattern(search);
        conditions.push(Prisma.sql`(
            d."mrn" ILIKE ${value} OR d."customsId" ILIKE ${value}
            OR ds."senderName" ILIKE ${value} OR ds."recipientName" ILIKE ${value}
            OR ds."contractHolder" ILIKE ${value} OR ds."customsOffice" ILIKE ${value}
            OR ds."declarationType" ILIKE ${value}
        )`);
    }
    const candidates = Prisma.sql`
        WITH candidates AS MATERIALIZED (
            SELECT d."id", d."companyId", d."date", d."updatedAt", d."status", d."mrn", d."customsId",
                CASE WHEN upper(btrim(d."mrn")) NOT IN ('', '-', '---', 'N/A')
                     THEN upper(btrim(d."mrn")) END AS mrn_key,
                d."senderName" AS "headerSender", d."recipientName" AS "headerRecipient",
                ds."id" IS NOT NULL AS has_summary,
                ds."registeredDate",
                ${completionDates ? Prisma.sql`ds."customsCompletedAt",` : Prisma.empty}
                ds."customsValue", ds."invoiceValueUah", ds."totalItems",
                ds."senderName", ds."recipientName", ds."contractHolder", ds."representativeName",
                ds."carrierName", ds."bankName", ds."customsOffice", ds."declarationType"
            FROM "Declaration" d
            JOIN "Company" c ON c."id" = d."companyId"
            LEFT JOIN "DeclarationSummary" ds ON ds."declarationId" = d."id"
            WHERE ${Prisma.join(conditions, ' AND ')}
        )`;
    // Keep the existing one-company archive rows; only combine overlapping MRNs across company scopes.
    if (!deduplicate) return Prisma.sql`${candidates}, selected AS (SELECT * FROM candidates)`;
    return Prisma.sql`${candidates},
        repeated AS (
            SELECT mrn_key FROM candidates WHERE mrn_key IS NOT NULL
            GROUP BY mrn_key HAVING count(*) > 1
        ),
        winners AS (
            SELECT DISTINCT ON (a.mrn_key) a.*
            FROM repeated r JOIN candidates a USING (mrn_key)
            JOIN "Declaration" src ON src."id" = a."id"
            ORDER BY a.mrn_key,
                ${completionDates ? Prisma.sql`a."customsCompletedAt" DESC NULLS LAST,` : Prisma.empty}
                -- 60.1 list-only envelopes are non-empty too. Look for the detail
                -- marker on colliding rows only; never load raw detail into the result.
                COALESCE(src."xmlData" ~ ${'^[[:space:]]*<|"data61_1"[[:space:]]*:[[:space:]]*"[^"]'}, false) DESC,
                a.has_summary DESC, (a."companyId" = ${scope.activeCompanyId}) DESC,
                a."updatedAt" DESC, a."id" ASC
        ),
        selected AS (
            SELECT * FROM candidates a WHERE NOT EXISTS (SELECT 1 FROM repeated r WHERE r.mrn_key = a.mrn_key)
            UNION ALL SELECT * FROM winners
        )`;
}

/** Resolve canonical winners across the complete cleared history, before applying overview dates. */
export function overviewCanonicalSelection(scope: MultiCompanyArchiveScope, guard: Prisma.Sql, completionDates = false) {
    return selection(scope, {}, {}, guard, completionDates);
}

function archivePeriod(filters: MultiCompanyArchiveFilters, fixedCalendar: boolean): Period {
    return {
        from: filters.dateFrom ? getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar) : undefined,
        to: filters.dateTo ? getArchiveDayBound(filters.dateTo, 'end', fixedCalendar) : undefined,
    };
}

export function multiCompanyHydrationFilter(scope: MultiCompanyArchiveScope): Prisma.DeclarationWhereInput {
    return {
        companyId: { in: scope.companyIds },
        company: { deletedAt: null, userCompanies: { some: { isActive: true, user: { email: scope.email } } } },
    };
}

export async function readCompanyScopedArchivePage(
    scope: MultiCompanyArchiveScope, filters: MultiCompanyArchiveFilters, fixedCalendar: boolean,
    sortColumn: string | null, sortDirection: 'asc' | 'desc', skip: number, pageSize: number,
) {
    const direction = sortColumn !== null && sortDirection === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;
    const field = ({
        mdNumber: Prisma.sql`"mrn"`, registeredDate: Prisma.sql`COALESCE("registeredDate", "date")`, status: Prisma.sql`"status"`,
        type: Prisma.sql`"declarationType"`, consignor: Prisma.sql`"senderName"`, consignee: Prisma.sql`"recipientName"`,
        invoiceValue: Prisma.sql`"invoiceValueUah"`, goodsCount: Prisma.sql`"totalItems"`,
    } as Record<string, Prisma.Sql>);
    // Match the date shown in the archive and the default downward arrow.
    const effectiveSort = sortColumn ?? 'registeredDate';
    const orderField = Object.hasOwn(field, effectiveSort) ? field[effectiveSort] : Prisma.sql`"date"`;
    const second = effectiveSort === 'registeredDate' ? Prisma.sql`, "date" ${direction}` : Prisma.empty;
    const [result] = await db.$queryRaw<{ total: number; ids: string[] }[]>(Prisma.sql`
        ${selection(scope, filters, archivePeriod(filters, fixedCalendar), undefined, false, scope.companyIds.length > 1)}
        SELECT (SELECT count(*)::int FROM selected) AS total,
            ARRAY(SELECT "id" FROM selected ORDER BY ${orderField} ${direction}${second}, "id" ASC
                  OFFSET ${skip} LIMIT ${pageSize}) AS ids
    `);
    return result ?? { total: 0, ids: [] };
}

export async function readMultiCompanyExportIds(scope: MultiCompanyArchiveScope, filters: MultiCompanyArchiveFilters, fixedCalendar: boolean) {
    const result = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
        ${selection(scope, filters, archivePeriod(filters, fixedCalendar))}
        SELECT "id" FROM selected ORDER BY "date" DESC, "id" DESC
    `);
    return result.map(r => r.id);
}

const aggregate = Prisma.sql`
    count(*)::int AS total, COALESCE(sum("customsValue"), 0)::float8 AS "totalCustomsValue",
    COALESCE(sum("invoiceValueUah"), 0)::float8 AS "totalInvoiceValue",
    COALESCE(sum("totalItems"), 0)::float8 AS "totalItems"
`;

interface MultiCompanyTotals { total: number; totalCustomsValue: number; totalInvoiceValue: number; totalItems: number }
interface TopMetric { count: number; totalValue: number }
type TopList<K extends string> = (TopMetric & Record<K, string>)[];
type MultiCompanyStatistics = MultiCompanyTotals & {
    byStatus: Record<'CLEARED' | 'PROCESSING' | 'REJECTED', number>;
    topHSCodes: TopList<'code'>;
} & { [K in keyof typeof groupFields]: TopList<(typeof groupFields)[K][1]> };

export async function readMultiCompanyArchiveStatistics(scope: MultiCompanyArchiveScope, filters: MultiCompanyArchiveFilters, fixedCalendar: boolean) {
    const groups = Object.entries(groupFields).map(([alias, [field, label]]) => Prisma.sql`
        COALESCE((SELECT jsonb_agg(jsonb_build_object(${label}::text, label, 'count', count, 'totalValue', value) ORDER BY count DESC, label)
            FROM (SELECT ${field} AS label, count(*)::int AS count, COALESCE(sum("customsValue"), 0) AS value
                FROM selected WHERE ${field} IS NOT NULL AND ${field} <> ''
                GROUP BY ${field} ORDER BY count DESC, ${field} LIMIT 10) t), '[]'::jsonb) AS ${Prisma.raw('"' + alias + '"')}
    `);
    const [result] = await db.$queryRaw<MultiCompanyStatistics[]>(Prisma.sql`
        ${selection(scope, filters, archivePeriod(filters, fixedCalendar))}
        SELECT ${aggregate},
            jsonb_build_object(
                'CLEARED', count(*) FILTER (WHERE "status" = 'CLEARED'),
                'PROCESSING', count(*) FILTER (WHERE "status" = 'PROCESSING'),
                'REJECTED', count(*) FILTER (WHERE "status" = 'REJECTED')
            ) AS "byStatus",
            ${Prisma.join(groups)},
            COALESCE((SELECT jsonb_agg(jsonb_build_object('code', code, 'count', count, 'totalValue', value) ORDER BY count DESC, code)
                FROM (SELECT h."hsCode" AS code, count(*)::int AS count, COALESCE(sum(s."customsValue"), 0) AS value
                    FROM selected s JOIN "DeclarationHsCode" h ON h."declarationId" = s."id"
                    ${filters.hsCode ? Prisma.sql`WHERE h."hsCode" ILIKE ${pattern(filters.hsCode)}` : Prisma.empty}
                    GROUP BY h."hsCode" ORDER BY count DESC, h."hsCode" LIMIT 10) t), '[]'::jsonb) AS "topHSCodes"
        FROM selected
    `);
    return result;
}

interface DashboardRecord {
    id: string; date: Date; registeredDate: Date | null; customsValue: number | null;
    invoiceValueUah: number | null; totalItems: number | null;
    headerSender: string | null; headerRecipient: string | null;
    senderName: string | null; recipientName: string | null; customsOffice: string | null; declarationType: string | null;
}

export async function readMultiCompanyDashboardRows(scope: MultiCompanyArchiveScope, period: Period) {
    return db.$queryRaw<DashboardRecord[]>(Prisma.sql`
        ${selection(scope, {}, period)}
        SELECT "id", "date", "registeredDate", "customsValue", "invoiceValueUah", "totalItems",
            "headerSender", "headerRecipient", "senderName", "recipientName", "customsOffice", "declarationType"
        FROM selected ORDER BY "date" DESC, "id" ASC
    `);
}

export async function readMultiCompanyPeriodTotals(scope: MultiCompanyArchiveScope, period: Period) {
    const [result] = await db.$queryRaw<MultiCompanyTotals[]>(Prisma.sql`
        ${selection(scope, {}, period)}
        SELECT ${aggregate} FROM selected
    `);
    return result;
}
