// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { getDeclarationsPaginated, getArchiveStatistics } from '@/actions/declarations';
import { getDashboardAnalytics } from '@/actions/analytics';
import { clearAllStatisticsCache } from '@/lib/statistics-cache';
import { GET } from '../route';
import { archivePageFixture } from './archive-page-fixture';

const m = vi.hoisted(() => ({
    pilot: vi.fn(),
    archivePage: vi.fn(),
    companySettings: vi.fn(),
    declaration: { count: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(async () => []) },
    summary: { aggregate: vi.fn(), groupBy: vi.fn(async () => []) },
}));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormContext: m.pilot }));
beforeEach(() => {
    clearAllStatisticsCache();
    m.pilot.mockResolvedValue({ companyId: 'test-company' });
    m.companySettings.mockResolvedValue({ syncSettings: { showEeDeclarations: true } });
});
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'test@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyWithAccess: async () => ({ success: true, companyId: 'test-company' }),
    filterAllowedCompanyIds: async (ids: string[]) => ids.filter(x => ['test-company', 'other-company'].includes(x)),
}));
vi.mock('@/lib/multi-company-archive', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/multi-company-archive')>(),
    readCompanyScopedArchivePage: m.archivePage,
}));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: async () => 40 }));
vi.mock('@/lib/db', () => ({ db: {
    company: { findUnique: m.companySettings },
    declaration: m.declaration, declarationSummary: m.summary, $queryRaw: vi.fn(async () => []),
}}));

function match(row: any, w: any): boolean {
    if (w instanceof Date) return row instanceof Date && row.getTime() === w.getTime();
    if (typeof w !== 'object' || w === null) return row === w;
    if (!row && row !== 0) return false;
    return Object.entries(w).every(([k,v]: [string,any]) => {
        if (k === 'NOT') return !match(row,v);
        if (k === 'endsWith') return String(row).endsWith(v);
        if (k === 'AND') return (Array.isArray(v)?v:[v]).every(x=>match(row,x));
        if (k === 'OR') return v.some((x: any)=>match(row,x));
        if (k === 'gte') return +row >= +v;
        if (k === 'lte') return +row <= +v;
        if (k === 'in') return v.includes(row);
        if (k === 'some') return Array.isArray(row) && row.some(entry=>match(entry,v));
        if (k === 'mode') return true;
        if (k === 'contains') return String(row).toLowerCase().includes(v.toLowerCase());
        return match(row[k],v);
    });
}

function row(id: string, day: number, curr: string, invoice: number, parts: number[] | null) {
    const date = new Date(Date.UTC(2026,10,day,12)), rate = curr === 'USD' ? 40 : 47;
    return { id, mrn: id, customsId: id, companyId: 'test-company', status: 'CLEARED', date,
        company: { deletedAt: null, userCompanies: [{ isActive: true, user: { email: 'test@example.invalid' } }] },
        summary: { registeredDate: date as Date | null, declarationType: 'ЕК 10 АА', invoiceCurrency: curr, currency: curr,
            invoiceValueUah: invoice * rate, customsValue: 0, totalItems: parts?.length || 0 },
        xmlData: parts && `<ccd><ccd_22_01>${curr}</ccd_22_01><ccd_22_02>${invoice}</ccd_22_02><ccd_23_01>${rate}</ccd_23_01>${parts.map((v,i)=>`<ccd_goods><ccd_32_01>${i+1}</ccd_32_01><ccd_42_01>${v}</ccd_42_01></ccd_goods>`).join('')}</ccd>`,
    };
}
function useRows(rows: ReturnType<typeof row>[]) {
    m.archivePage.mockImplementation(archivePageFixture(rows));
    const select = (where: any) => rows.filter(row=>match(row,where?.id?.in ? {id: where.id, companyId: where.companyId} : where));
    m.declaration.count.mockImplementation(async ({ where }) => select(where).length);
    m.declaration.findMany.mockImplementation(async ({ where, take, skip=0, cursor }) => {
        const chosen = select(where);
        const start = cursor ? chosen.findIndex(x=>x.id===cursor.id)+skip : skip;
        return chosen.slice(start,take===undefined?undefined:start+take);
    });
    m.summary.aggregate.mockImplementation(async ({ where, _count }) => {
        const chosen = rows.filter(row=>match({...row.summary,declaration:row},where));
        return { _count: _count === true ? chosen.length : { _all: chosen.length }, _sum: {
            invoiceValueUah: chosen.reduce((sum,r)=>sum+r.summary.invoiceValueUah,0),
            customsValue: chosen.reduce((sum,r)=>sum+r.summary.customsValue,0), totalItems: chosen.reduce((sum,r)=>sum+r.summary.totalItems,0),
        }};
    });
}
async function book(filters: Record<string,string>) {
    const params = new URLSearchParams({ columns:'mrn,goodsInvoiceValueUah',columnOrder:'mrn,goodsInvoiceValueUah',...filters });
    const response=await GET(new Request(`http://localhost/api/archive/export-extended?${params}`));
    const workbook=new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    const rows: [string,number][]=[];
    workbook.worksheets[0].eachRow((row,i)=>{ if(i>1) rows.push([String(row.getCell(1).value),Number(row.getCell(2).value)]); });
    return rows;
}
const list = (filters: Record<string,string>)=>getDeclarationsPaginated(1,20,filters,null,'desc','list61');
it('includes the entire selected day in the report, archive and Excel', async () => {
    const first = row('SYNTH-A', 20, 'USD', 100, [30, 70]);
    const last = row('SYNTH-B', 20, 'USD', 50, [50]);
    const next = row('SYNTH-C', 21, 'USD', 500, [500]);
    first.date.setUTCHours(0, 0, 0, 0);
    last.date.setUTCHours(23, 59, 59, 999);
    next.date.setUTCHours(0, 0, 0, 0);
    useRows([first, last, next]);

    const dates = { dateFrom: '2026-11-20', dateTo: '2026-11-20' };
    const archive = await list(dates);
    const report = await getDashboardAnalytics(dates);
    const stats = await getArchiveStatistics(dates, 'list61');

    expect([archive.total, stats?.total, stats?.totalInvoiceValue]).toEqual([2, 2, 6000]);
    expect([report?.total, report?.totalInvoiceValueUah]).toEqual([2, 6000]);
    expect(await book(dates)).toEqual([['SYNTH-A', 1200], ['SYNTH-A', 2800], ['SYNTH-B', 2000]]);
});

it('preserves explicit timestamp cutoffs in dashboard presets', async () => {
    useRows([row('SYNTH-A', 20, 'USD', 100, [100])]);
    const report = await getDashboardAnalytics({
        dateFrom: '2026-11-20T00:00:00.000Z',
        dateTo: '2026-11-20T11:59:59.999Z',
    });
    expect(report?.total).toBe(0);
});

it('intersects archive date, currency and search filters without changing the Excel selection', async () => {
    const registered = row('SYNTH-A', 19, 'USD', 100, [100]);
    registered.summary.registeredDate = new Date('2026-11-20T12:00:00Z');
    registered.summary.currency = 'UAH'; // Invoice currency alone may match.
    const dated = row('SYNTH-B', 20, 'USD', 50, [50]);
    dated.summary.registeredDate = new Date('2026-11-19T12:00:00Z');
    const otherCompany = { ...row('SYNTH-A-OTHER', 20, 'USD', 900, [900]), companyId: 'other-company' };
    useRows([
        registered, dated,
        row('SYNTH-A-EUR', 20, 'EUR', 100, [100]),
        row('SYNTH-A-OLDER', 19, 'USD', 50, [50]),
        otherCompany,
    ]);

    const f = { dateFrom: '2026-11-20', dateTo: '2026-11-20', currency: 'USD' };
    const check = async (filters: Record<string, string>, count: number, total: number, lines: [string, number][]) => {
        const archive = await list(filters);
        const stats = await getArchiveStatistics(filters, 'list61');
        expect([archive.total, stats?.total, stats?.totalInvoiceValue]).toEqual([count, count, total]);
        expect(await book(filters)).toEqual(lines);
    };

    await check(f, 2, 6000, [['SYNTH-A', 4000], ['SYNTH-B', 2000]]);
    await check({ ...f, searchTerm: 'synth-a' }, 1, 4000, [['SYNTH-A', 4000]]);
});

it('does not change another single company outside the pilot', async () => {
    const other = { ...row('SCOPE-B', 24, 'EUR', 100, [100]), companyId: 'other-company' };
    useRows([row('SCOPE-A', 24, 'EUR', 100, [100]), other]);
    const f = { dateFrom: '2026-11-24', dateTo: '2026-11-24', currency: 'USD' };
    const pilotStats = await getArchiveStatistics(f, 'list61', ['test-company']);
    expect(pilotStats?.total).toBe(0);
    for (const [companyIds, legacyCount] of [
        [['other-company'], 1],
    ] as const) {
        const stats = await getArchiveStatistics(f, 'list61', [...companyIds]);
        const report = await getDashboardAnalytics({ ...f, companyIds: [...companyIds] });
        expect(stats?.total).toBe(legacyCount);
        expect(report?.total).toBe(0);
    }
});

it('returns to the old behavior after the existing pilot closes, even with cached pilot statistics', async () => {
    useRows([row('EXPIRED-A', 25, 'EUR', 100, [100])]);
    const f = { dateFrom: '2026-11-25', dateTo: '2026-11-25', currency: 'USD' };
    expect((await getArchiveStatistics(f, 'list61'))?.total).toBe(0);
    expect((await getDashboardAnalytics(f))?.total).toBe(1);
    m.pilot.mockResolvedValue(null);
    expect((await getArchiveStatistics(f, 'list61'))?.total).toBe(1);
    expect((await getDashboardAnalytics(f))?.total).toBe(0);
});

async function exportPreview(filters: Record<string, string>) {
    const query = new URLSearchParams({ ...filters, preview: '1' });
    return GET(new Request(`http://localhost/api/archive/export-extended?${query}`));
}

it('counts declarations rather than goods, sharing export scope and XML eligibility across batches', async () => {
    const fixtures = Array.from({ length: 200 }, (_, i) => row(`BATCH-${i}`, 27, 'USD', 100, [100]));
    useRows([
        ...fixtures,
        row('DETAILS', 27, 'USD', 100, [10, 90]),
        row('NO-DETAILS', 27, 'USD', 0, null),
        { ...row('LIST-ONLY', 27, 'USD', 0, null), xmlData: '{"data60_1":{"MRN":"LIST-ONLY"}}' },
        { ...row('BAD-DETAILS', 27, 'USD', 0, null), xmlData: '{"data61_1":"not XML"}' },
        row('OTHER-CURRENCY', 27, 'EUR', 100, [100]),
        row('OUTSIDE-PERIOD', 26, 'USD', 100, [100]),
        { ...row('OTHER-COMPANY', 27, 'USD', 100, [100]), companyId: 'other-company' },
    ]);
    const f = { dateFrom: '2026-11-27', dateTo: '2026-11-27', currency: 'USD' };
    const response = await exportPreview(f);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ found: 204, ready: 201, skipped: 3 });

    const rows = await book(f);
    expect(rows).toHaveLength(202);
    expect(new Set(rows.map(([id]) => id)).size).toBe(201);
});

it('returns a clean zero result without including a declaration from another date', async () => {
    useRows([row('OUTSIDE-PERIOD', 27, 'USD', 100, [100])]);
    expect(await (await exportPreview({ dateFrom: '2026-11-28' })).json())
        .toEqual({ found: 0, ready: 0, skipped: 0 });
});

it('does not expose preview outside the pilot while keeping legacy downloads available', async () => {
    useRows([row('DETAILS', 27, 'USD', 100, [100])]);
    expect((await exportPreview({ companyIds: 'other-company' })).status).toBe(404);
    expect((await exportPreview({ companyIds: 'test-company,other-company' })).status).toBe(404);
    m.pilot.mockResolvedValue(null);
    expect((await exportPreview({})).status).toBe(404);
    expect(await book({})).toEqual([['DETAILS', 4000]]);
});

it('rechecks confirmed preview counts when details arrive before download', async () => {
    const ready = row('DETAILS', 27, 'USD', 100, [100]);
    useRows([ready, row('PENDING', 27, 'USD', 100, null)]);
    expect(await (await exportPreview({ companyIds: 'test-company' })).json())
        .toEqual({ found: 2, ready: 1, skipped: 1 });
    useRows([ready, row('PENDING', 27, 'USD', 100, [100])]);
    const changed = await GET(new Request('http://localhost/api/archive/export-extended?companyIds=test-company&expectedCounts=2,1'));
    expect(changed.status).toBe(409);
    expect(await book({ companyIds: 'test-company', expectedCounts: '2,2' })).toEqual([['DETAILS', 4000], ['PENDING', 4000]]);
});

function sample(id: string, date: string, customsValue: number, kind = 'ІМ 40 ДЕ', registered = true) {
    const r = row(id, 20, 'USD', 0, []);
    r.date = new Date(date);
    r.summary.registeredDate = registered ? r.date : null;
    r.summary.declarationType = kind;
    r.summary.customsValue = customsValue;
    return r;
}

it('compares the adjacent periods using the same date field alternatives and ЕЕ setting', async () => {
    m.companySettings.mockResolvedValue({ syncSettings: { showEeDeclarations: false } });
    useRows([
        sample('CURRENT', '2026-11-20T12:00:00Z', 6000),
        sample('CURRENT-EE', '2026-11-20T13:00:00Z', 9000, 'ІМ 40 ЕЕ'),
        sample('PREV', '2026-11-19T11:00:00Z', 4000),
        sample('PREV-EE', '2026-11-19T12:00:00Z', 6000, 'ІМ 40 ЕЕ'),
        sample('PREV-FALLBACK', '2026-11-19T13:00:00Z', 1000, 'ІМ 40 ДЕ', false),
        sample('PREV-FALLBACK-2', '2026-11-19T14:00:00Z', 1000, 'ІМ 40 ДЕ', false),
    ]);
    const prev = await getDashboardAnalytics({ dateFrom: '2026-11-19', dateTo: '2026-11-19' });
    const current = await getDashboardAnalytics({ dateFrom: '2026-11-20', dateTo: '2026-11-20' });
    expect([current?.total, current?.totalCustomsValue]).toEqual([1, 6000]);
    expect([prev?.total, prev?.totalCustomsValue]).toEqual([3, 6000]);
    expect(current?.comparison).toMatchObject({
        lastPeriodCount: 3, lastPeriodValue: 6000, countChange: -67, valueChange: 0,
        periods: {
            current: { from: '2026-11-20T00:00:00.000Z', to: '2026-11-20T23:59:59.999Z' },
            previous: { from: '2026-11-19T00:00:00.000Z', to: '2026-11-19T23:59:59.999Z' },
            dateOnly: true,
        },
    });
});

it('reports no comparable percentage when the previous period is zero', async () => {
    useRows([sample('CURRENT', '2026-11-22T12:00:00Z', 5000)]);
    const current = await getDashboardAnalytics({ dateFrom: '2026-11-22', dateTo: '2026-11-22' });
    expect(current?.comparison).toMatchObject({ thisPeriodCount: 1, lastPeriodCount: 0, countChange: null, thisPeriodValue: 5000, lastPeriodValue: 0, valueChange: null });
});

it('omits comparison for all-time or open-ended periods, without reusing cached pilot results elsewhere', async () => {
    useRows([sample('ALL-TIME', '2024-03-05T11:00:00Z', 1000)]);
    expect(await getDashboardAnalytics()).toMatchObject({ comparison: null, customsAveragePilot: true });
    expect((await getDashboardAnalytics({ dateFrom: '2024-01-01' }))?.comparison).toBeNull();
    m.pilot.mockResolvedValue(null);
    expect(await getDashboardAnalytics()).toMatchObject({ comparison: { thisPeriodCount: 1 }, customsAveragePilot: false });
});

it('includes the first and final milliseconds of the prior window, not adjacent records', async () => {
    useRows([
        sample('PREV-EARLIER', '2026-11-18T23:59:59.999Z', 9000),
        sample('PREV-FIRST', '2026-11-19T00:00:00.000Z', 2000),
        sample('PREV-LAST', '2026-11-19T23:59:59.999Z', 3000),
        sample('CURRENT-FIRST', '2026-11-20T00:00:00.000Z', 4000),
        sample('CURRENT-LAST', '2026-11-20T23:59:59.999Z', 5000),
        sample('CURRENT-NEXT', '2026-11-21T00:00:00.000Z', 9000),
    ]);
    const current = await getDashboardAnalytics({ dateFrom: '2026-11-20', dateTo: '2026-11-20' });
    expect(current?.comparison).toMatchObject({
        thisPeriodCount: 2, lastPeriodCount: 2, thisPeriodValue: 9000, lastPeriodValue: 5000,
        countChange: 0, valueChange: 80,
    });
});

it('uses the seven actual calendar dates in dashboard preset, archive and Excel, only on the pilot', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T11:10:00Z'));
    try {
        const rows = [
            row('OUT-BEFORE', 13, 'USD', 10, [10]),
            row('FIRST', 14, 'USD', 25, [10, 15]),
            row('LAST', 20, 'USD', 5, [5]),
            row('OUT-AFTER', 21, 'USD', 10, [10]),
        ];
        rows[1].date.setUTCHours(0, 0, 0, 0);
        rows[2].date.setUTCHours(23, 59, 59, 999);
        useRows(rows);
        const dates = { dateFrom: '2026-11-14', dateTo: '2026-11-20' };
        const legacyBounds = { dateFrom: '2026-11-13T00:00:00.000Z', dateTo: '2026-11-20T23:59:59.999Z' };
        const report = await getDashboardAnalytics({ preset: '7d', ...legacyBounds });
        expect(report).toMatchObject({ total: 2, totalItems: 3, trendScope: 'selected', trendCadence: 'day',
            comparison: { periods: { dateOnly: true,
                current: { from: '2026-11-14T00:00:00.000Z', to: '2026-11-20T23:59:59.999Z' },
                previous: { from: '2026-11-07T00:00:00.000Z', to: '2026-11-13T23:59:59.999Z' },
            } } });
        expect(report?.trends).toHaveLength(7);
        expect(report?.trends.reduce((n: number, p: { count: number }) => n + p.count, 0)).toBe(2);
        expect(new Set((await book(dates)).map(r => r[0]))).toEqual(new Set(['FIRST', 'LAST']));
        const archive = await list(dates);
        expect(archive.declarations.map(x => x.id).sort()).toEqual(['FIRST', 'LAST']);
        m.pilot.mockResolvedValue(null);
        const legacy = await getDashboardAnalytics({ preset: '7d', ...legacyBounds });
        expect(legacy?.total).toBe(3);
        expect(legacy?.trendScope).toBeUndefined();
    } finally {
        vi.useRealTimers();
    }
});
