'use server';

import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { getOverviewCompany } from '@/lib/overview-access';
import { currentOverviewDay, isOverviewRange, parseOverviewDay, type OverviewDay, type OverviewRange, type OverviewSnapshot } from '@/lib/pilot-overview-model';
import { readOverviewPayments } from '@/lib/pilot-overview-payments';

const PAGE_SIZE = 12;
const PAYMENT_BATCH = 30;
const PAYMENT_LIMIT = 5000;
const PAYMENT_TIME_LIMIT_MS = 12_000;

async function scope(expectedCompanyId?: unknown) {
    const company = await getOverviewCompany();
    if (!company || (expectedCompanyId !== undefined && expectedCompanyId !== company.id)) return null;
    const settings = company.syncSettings as { showEeDeclarations?: boolean } | null;
    return { companyId: company.id, showEe: settings?.showEeDeclarations === true };
}

function eligible(companyId: string, showEe: boolean) {
    // PostgreSQL timestamp columns store UTC-encoded calendar days in MRNode.
    return Prisma.sql`d."companyId" = ${companyId}
        AND d."status" = 'CLEARED'
        AND (${showEe} OR right(trim(coalesce(s."declarationType", '')), 2) <> 'ЕЕ')`;
}
// One declaration belongs to one day across the overview: registration first,
// with the saved declaration date only when registration is unavailable.
const overviewDate = Prisma.sql`coalesce(s."registeredDate", d."date")`;
function rangeBounds(r: OverviewRange) {
    return Prisma.sql`${overviewDate}::date BETWEEN ${r.from}::date AND ${r.to}::date`;
}

export async function getPilotOverview(): Promise<(OverviewSnapshot & { companyId: string }) | null> {
    const access = await scope();
    if (!access) return null;
    const today = currentOverviewDay();
    const [data, sync] = await Promise.all([
        db.$queryRaw<OverviewDay[]>(Prisma.sql`
            SELECT to_char(${overviewDate}::date, 'YYYY-MM-DD') AS day,
                count(*)::int AS count,
                count(*) FILTER (WHERE upper(left(trim(s."declarationType"),2)) IN ('ІМ','IM'))::int AS imports,
                count(*) FILTER (WHERE upper(left(trim(s."declarationType"),2)) IN ('ЕК','EK','EX'))::int AS exports,
                coalesce(sum(s."customsValue"),0)::float8 AS customs,
                coalesce(sum(s."invoiceValueUah"),0)::float8 AS invoice,
                count(s."customsValue")::int AS "customsKnown"
            FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d."id"
            WHERE ${eligible(access.companyId, access.showEe)}
                AND ${overviewDate}::date BETWEEN DATE '1900-01-01' AND ${today}::date
            GROUP BY 1 ORDER BY 1
        `),
        db.backgroundSyncState.findUnique({where:{companyId:access.companyId}, select:{
            lastCompletedAt:true,
            days:{ where:{closed:true, verifiedAt:{not:null}, day:{lte:today}}, select:{day:true}, orderBy:{day:'asc'} },
        }}),
    ]);
    const firstDay = data[0]?.day ?? null;
    const verified = (sync?.days ?? []).map(d => d.day).filter(d => !!parseOverviewDay(d));
    return { companyId: access.companyId, today, firstDay, days: data, verified, lastCheckedAt: sync?.lastCompletedAt?.toISOString() ?? null };
}

type StoredRow = { id:string; number:string | null; day:string; type:string | null; customs:number | null };
export async function getPilotOverviewDeclarations(range: unknown, page: unknown, companyId: unknown) {
    if (typeof companyId !== 'string') return null;
    const access = await scope(companyId);
    if (!access || !isOverviewRange(range, currentOverviewDay()) || typeof page !== 'number' || !Number.isInteger(page) || page < 0 || page > 50_000) return null;
    const r = range;
    const predicate = Prisma.sql`${eligible(access.companyId, access.showEe)} AND ${rangeBounds(r)}`;
    const [rows, total] = await Promise.all([
        db.$queryRaw<StoredRow[]>(Prisma.sql`
        SELECT d."id", coalesce(d."mrn",d."customsId") AS number,
            to_char(${overviewDate}::date,'YYYY-MM-DD') AS day,
            s."declarationType" AS type, s."customsValue" AS customs
        FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d."id"
        WHERE ${predicate}
        ORDER BY ${overviewDate} DESC, d."id" ASC LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}
        `),
        db.$queryRaw<{ count:number }[]>(Prisma.sql`
        SELECT count(*)::int AS count FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId"=d."id"
        WHERE ${predicate}`),
    ]);
    return { rows, total: total[0]?.count ?? 0, pageSize: PAGE_SIZE };
}

type PaymentRow={ id:string; raw:string | null; day:string };
type PaymentSuccess={ ok:true; values:Array<{code:string;cents:number}>; days:Array<{day:string;cents:number;complete:boolean}>; scanned:number; incomplete:number };
type PaymentResult=PaymentSuccess|{ok:false;reason:'unavailable'|'narrow'};
export async function getPilotOverviewPayments(range: unknown, companyId: unknown): Promise<PaymentResult> {
    if (typeof companyId !== 'string') return {ok:false,reason:'unavailable'};
    const access = await scope(companyId);
    if (!access || !isOverviewRange(range,currentOverviewDay())) return {ok:false,reason:'unavailable'};
    const since = Date.now();
    const predicate = Prisma.sql`${eligible(access.companyId,access.showEe)} AND ${rangeBounds(range)}`;
    const result = await db.$queryRaw<{count:number}[]>(Prisma.sql`
        SELECT count(*)::int AS count FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId"=d."id"
        WHERE ${predicate}`);
    if ((result[0]?.count ?? 0) > PAYMENT_LIMIT) return {ok:false,reason:'narrow'};
    let cursor = '', scanned = 0, incomplete = 0;
    const values = new Map<string,number>();
    const days = new Map<string,{day:string;cents:number;complete:boolean}>();
    for (;;) {
        if (Date.now()-since>PAYMENT_TIME_LIMIT_MS || scanned>PAYMENT_LIMIT) return {ok:false,reason:'narrow'};
        const rows: PaymentRow[] = await db.$queryRaw<PaymentRow[]>(Prisma.sql`
            SELECT d."id", d."xmlData" AS raw, to_char(coalesce(s."registeredDate",d."date")::date,'YYYY-MM-DD') AS day
            FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId"=d."id"
            WHERE ${predicate} AND d."id" > ${cursor} ORDER BY d."id" ASC LIMIT ${PAYMENT_BATCH}
        `);
        for (const row of rows) {
            scanned++;
            const p = readOverviewPayments(row.raw);
            const day = days.get(row.day) ?? {day:row.day,cents:0,complete:true};
            if (!p || p.incomplete) { day.complete = false; incomplete++; }
            if (p) for (const [code,cents] of Object.entries(p.values)) {
                values.set(code,(values.get(code) ?? 0)+cents);
                day.cents += cents;
            }
            days.set(row.day,day);
        }
        if (rows.length < PAYMENT_BATCH) break;
        cursor = rows.at(-1)!.id;
    }
    return {ok:true,values:[...values.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([code,cents])=>({code,cents})), days:[...days.values()], scanned, incomplete};
}
