// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';

vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({
    auth: async () => ({ user: { id: 'dedup-user', email: 'dedup@example.invalid' } }),
}));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: async () => 40 }));

const url = new URL(process.env.DATABASE_URL || 'postgresql://localhost:1/off');
const enabled = process.env.MRNODE_MULTI_ARCHIVE_TEST_DB === '1' &&
    url.hostname === '127.0.0.1' && url.pathname === '/mrnode_multi_archive_test' && url.username === 'mrnode_test';
const own = 'dedup-own', client = 'dedup-client', foreign = 'dedup-foreign', user = 'dedup-user';
const A = '26UA123000000001A1', B = '26UA123000000002B2', C = '26UA123000000003C3';
const prev = '26UA123000000004D4';
const scope = [own, client, foreign];
const dates = { dateFrom: '2026-11-20', dateTo: '2026-11-20' };
const reportDates = { dateFrom: '2026-11-20T00:00:00.000Z', dateTo: '2026-11-20T23:59:59.999Z' };
let canUseForm: typeof import('@/lib/archive-form-pilot-access').getArchiveDeclarationFormAccess;
let db: typeof import('@/lib/db').db;
let list: typeof import('@/actions/declarations').getDeclarationsPaginated;
let statistics: typeof import('@/actions/declarations').getArchiveStatistics;
let dashboard: typeof import('@/actions/analytics').getDashboardAnalytics;
let details: typeof import('@/actions/analytics').getDeclarationById;
let raw: typeof import('@/app/api/declarations/[id]/route').GET;
let download: typeof import('@/app/api/archive/export-extended/route').GET;

function detailXml(mrn: string, value: number, goods: number) {
    return `<ccd><MRN>${mrn}</MRN><ccd_22_01>UAH</ccd_22_01><ccd_22_02>${value}</ccd_22_02>${Array.from({ length: goods }, (_, i) =>
        `<ccd_goods><ccd_32_01>${i + 1}</ccd_32_01><ccd_42_01>${value / goods}</ccd_42_01></ccd_goods>`).join('')}</ccd>`;
}

async function seed(id: string, companyId: string, mrn: string | null, value: number, goods = 1, hasDetails = true, day = 20) {
    const date = new Date(Date.UTC(2026, 10, day, 13));
    return db.declaration.create({ data: {
        id, companyId, mrn, date, status: 'CLEARED',
        // Older broker copy has a list envelope but no full details. Do not
        // mistake a non-empty envelope or later local update for a better copy.
        xmlData: hasDetails ? (id === 'client-b' ? JSON.stringify({ data61_1: detailXml(mrn ?? '', value, goods) }) : detailXml(mrn ?? '', value, goods))
            : JSON.stringify({ data60_1: { MRN: mrn, ccd_status: 'R' } }),
        summary: { create: {
            registeredDate: date, declarationType: 'ІМ 40 ДЕ', currency: 'UAH', invoiceCurrency: 'UAH',
            senderName: id === 'client-b' ? 'Постачальник_50%' : 'Тестовий постачальник',
            representativeName: 'Тестове представництво', customsValue: value, invoiceValueUah: value, totalItems: goods,
        } },
        hsCodes: { create: { hsCode: '0101000000' } },
    } });
}

describe.runIf(enabled)('combined archive and reports on isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('@/lib/db'));
        ({ getArchiveDeclarationFormAccess: canUseForm } = await import('@/lib/archive-form-pilot-access'));
        ({ getDeclarationsPaginated: list, getArchiveStatistics: statistics } = await import('@/actions/declarations'));
        ({ getDashboardAnalytics: dashboard, getDeclarationById: details } = await import('@/actions/analytics'));
        ({ GET: raw } = await import('@/app/api/declarations/[id]/route'));
        ({ GET: download } = await import('@/app/api/archive/export-extended/route'));
        await db.company.createMany({ data: [own, client, foreign].map((id, n) => ({
            id, edrpou: '8765432' + n, name: id, syncSettings: { showEeDeclarations: true },
        })) });
        await db.user.create({ data: { id: user, email: 'dedup@example.invalid', passwordHash: 'no-auth',
            activeCompanyId: own, companies: { create: [{ companyId: own, role: 'OWNER' }, { companyId: client, role: 'VIEWER' }] } } });
        await seed('own-a', own, A, 100);
        await seed('client-b', client, B, 200, 2);
        await seed('own-b', own, ` ${B.toLowerCase()} `, 900, 1, false);
        await seed('client-c', client, C, 300);
        await seed('foreign-b', foreign, B, 9999);
        await seed('foreign-q', foreign, '26UA123000000099Q9', 9999);
        await seed('own-prev', own, prev, 40, 1, true, 19);
        await seed('client-prev', client, prev, 40, 1, true, 19);
        await seed('own-no-mrn', own, null, 0, 1, false, 22);
        await seed('client-no-mrn', client, ' ', 0, 1, false, 22);
        await seed('own-placeholder', own, '---', 0, 1, false, 22);
        await seed('client-placeholder', client, '---', 0, 1, false, 22);
    });
    afterAll(async () => { if (db) await db.$disconnect(); });

    const page = (n = 1, size = 20, filters = dates) => list(n, size, filters, null, 'desc', 'list61', scope);
    async function workbook(companyIds = scope) {
        const params = new URLSearchParams({ ...dates, columns: 'mrn', columnOrder: 'mrn' });
        companyIds.forEach(id => params.append('companyIds', id));
        const response = await download(new Request('http://localhost/api/archive/export-extended?' + params));
        expect(response.status).toBe(200);
        const book = new ExcelJS.Workbook();
        await book.xlsx.load(await response.arrayBuffer());
        const rows: string[] = [];
        book.worksheets[0].eachRow((row, index) => { if (index > 1) rows.push(String(row.getCell(1).value)); });
        return rows;
    }

    it('deduplicates before pagination and picks complete authorized detail', async () => {
        const first = await page(1, 2);
        const next = await page(2, 2);
        expect([first.total, next.total, first.totalPages]).toEqual([3, 3, 2]);
        expect([...first.declarations, ...next.declarations].map(row => row.id).sort())
            .toEqual(['client-b', 'client-c', 'own-a']);
        const selected = [...first.declarations, ...next.declarations].find(row => row.id === 'client-b');
        expect(selected).not.toHaveProperty('xmlData');
        expect((await details('client-b'))?.mrn).toBe(B);
        expect(await details('foreign-b')).toBeNull();
        const ownOnly = await list(1, 20, dates, null, 'desc', 'list61', [own]);
        expect(ownOnly.declarations.map(row => row.id).sort()).toEqual(['own-a', 'own-b']);
    });

    it('makes archive/report sums and XLSX agree, without collapsing separate goods', async () => {
        expect(await statistics(dates, 'list61', scope)).toMatchObject({
            total: 3, totalCustomsValue: 600, totalInvoiceValue: 600, totalItems: 4, byStatus: { CLEARED: 3 },
            topRepresentatives: [{ name: 'Тестове представництво', count: 3, totalValue: 600 }],
            topHSCodes: [{ code: '0101000000', count: 3, totalValue: 600 }],
        });
        expect(await dashboard({ ...reportDates, companyIds: scope })).toMatchObject({
            total: 3, totalCustomsValue: 600, totalInvoiceValueUah: 600, totalItems: 4,
            comparison: { lastPeriodCount: 1, lastPeriodValue: 40 },
        });
        expect((await workbook()).sort()).toEqual([A, B, B, C]);
    });

    it('compares the same complete calendar days for authorized companies, hiding EE and deduplicating both windows', async () => {
        // Separate dates so earlier count/Excel fixtures are unaffected.
        const D = '26UA123000000010D0';
        const P = '26UA123000000011P1';
        await seed('period-full', client, D, 120, 1, true, 30);
        await seed('period-copy', own, D, 999, 1, false, 30);
        await seed('period-foreign', foreign, '26UA123000000012F2', 999, 1, true, 30);
        await seed('period-prev', client, P, 120, 1, true, 29);
        await seed('period-prev-copy', own, P, 999, 1, false, 29);
        await seed('period-prev-ee', own, '26UA123000000013E3', 999, 1, true, 29);
        const lastMoment = new Date('2026-11-30T23:59:59.999Z');
        await db.declaration.updateMany({ where: { id: { in: ['period-full', 'period-copy'] } }, data: { date: lastMoment } });
        // 'period-full' qualifies by saved date with a registration outside
        // the interval. The previous complete copy has no registration date.
        await db.declarationSummary.updateMany({
            where: { declarationId: { in: ['period-full', 'period-copy'] } },
            data: { registeredDate: new Date('2026-12-01T00:00:00Z') },
        });
        await db.declarationSummary.updateMany({
            where: { declarationId: 'period-prev' }, data: { registeredDate: null },
        });
        await db.declarationSummary.updateMany({
            where: { declarationId: 'period-prev-ee' }, data: { declarationType: 'ІМ 40 ЕЕ' },
        });
        await db.company.update({ where: { id: own }, data: { syncSettings: { showEeDeclarations: false } } });
        try {
            const date = '2026-11-30';
            const current = await dashboard({ dateFrom: date, dateTo: date, companyIds: scope });
            expect(current).toMatchObject({
                total: 1, totalCustomsValue: 120, trendScope: 'selected', trendCadence: 'day',
                trends: [{ date, count: 1, customsValue: 120 }],
                comparison: {
                    thisPeriodCount: 1, lastPeriodCount: 1, thisPeriodValue: 120, lastPeriodValue: 120,
                    countChange: 0, valueChange: 0,
                    periods: {
                        dateOnly: true,
                        current: { from: '2026-11-30T00:00:00.000Z', to: '2026-11-30T23:59:59.999Z' },
                        previous: { from: '2026-11-29T00:00:00.000Z', to: '2026-11-29T23:59:59.999Z' },
                    },
                },
            });
            expect(await dashboard({
                dateFrom: date, dateTo: '2026-11-30T23:59:59.998Z', companyIds: scope,
            })).toMatchObject({ total: 0 });
            expect(await dashboard({ companyIds: scope })).toMatchObject({ comparison: null, trendScope: 'recent30' });
            expect(await dashboard({ companyIds: scope, dateFrom: date })).toMatchObject({ comparison: null });
        } finally {
            await db.company.update({ where: { id: own }, data: { syncSettings: { showEeDeclarations: true } } });
        }
    });

    it('intersects filters, treats wildcard characters literally, and keeps records without an MRN distinct', async () => {
        const special = { ...dates, consignor: 'альник_50%', currency: 'UAH', searchTerm: B };
        expect((await page(1, 20, special)).declarations.map(row => row.id)).toEqual(['client-b']);
        expect(await statistics({ ...special, currency: 'EUR' }, 'list61', scope)).toMatchObject({ total: 0 });
        expect((await page(1, 20, { dateFrom: '2026-11-22', dateTo: '2026-11-22' })).declarations.map(row => row.id).sort())
            .toEqual(['client-no-mrn', 'client-placeholder', 'own-no-mrn', 'own-placeholder']);
    });

    it('preserves every result across four tied pages and collapses overlaps before paging', async () => {
        const date = new Date('2026-11-25T13:00:00Z');
        const ids = Array.from({ length: 605 }, (_, i) => 'large-' + String(i).padStart(4, '0'));
        const entries = ids.map((id, i) => ({ id, mrn: 'LARGE-' + id, companyId: i % 2 === 0 ? own : client, date }));
        const duplicate = { ...entries[0], id: 'large-duplicate', companyId: client };
        const otherCompany = { ...entries[0], id: 'large-outside', mrn: 'LARGE-OUTSIDE', companyId: foreign };
        const wrongBank = { ...entries[0], id: 'large-wrong-bank', mrn: 'LARGE-WRONG' };
        const records = [...entries, duplicate, otherCompany, wrongBank];
        await db.declaration.createMany({ data: records });
        await db.declarationSummary.createMany({ data: records.map(({ id }) => ({
            declarationId: id, registeredDate: date, bankName: id === wrongBank.id ? 'Інший' : 'Тестовий банк',
            carrierName: 'Вигаданий перевізник', representativeName: 'Тестовий представник',
        })) });
        const actual: string[] = [];
        for (let n = 1; n <= 4; n++) {
            const r = await list(n, 200, { searchTerm: 'large-', bank: 'тестовий банк', carrier: 'перевізник',
                representative: 'представник' }, 'registeredDate', 'desc', 'list61', scope);
            expect([r.total, r.totalPages, r.declarations.length]).toEqual([605, 4, n < 4 ? 200 : 5]);
            actual.push(...r.declarations.map(row => row.id));
        }
        expect(actual).toEqual(ids);
    });

    it('keeps the released form tied to current membership rather than the active selector', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        try {
            expect(await canUseForm(own)).toBe('enabled');
            expect(await canUseForm(client)).toBe('enabled');
            expect(await canUseForm(foreign)).toBe('denied');
            const otherOnly = await list(1, 20, dates, null, 'desc', 'list61', [client]);
            expect(otherOnly.declarations.map(row => row.id).sort()).toEqual(['client-b', 'client-c']);
            expect((await list(1, 20, dates, null, 'desc', 'list61', [foreign])).declarations).toEqual([]);
        } finally { vi.unstubAllEnvs(); }
    });

    it('keeps the broker copy, but none of the client data after access is revoked', async () => {
        const read = (id: string) => raw(new Request('http://localhost/api/declarations/fixture'), { params: Promise.resolve({ id }) });
        const allowed = await read('client-b');
        expect(allowed.status).toBe(200);
        expect(allowed.headers.get('Cache-Control')).toBe('private, no-store');
        expect(await read('foreign-b')).toHaveProperty('status', 404);
        await db.userCompany.update({ where: { userId_companyId: { userId: user, companyId: client } }, data: { isActive: false } });
        expect((await page()).declarations.map(row => row.id).sort()).toEqual(['own-a', 'own-b']);
        expect(await details('client-b')).toBeNull();
        expect((await list(1, 20, dates, null, 'desc', 'list61', [client])).declarations).toEqual([]);
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        try { expect(await canUseForm(client)).toBe('denied'); }
        finally { vi.unstubAllEnvs(); }
        const revoked = await read('client-b');
        expect(revoked.status).toBe(404);
        expect(await revoked.json()).toEqual({ error: 'Not found' });
        expect(await read('own-a')).toHaveProperty('status', 200);
        expect(await statistics(dates, 'list61', scope)).toMatchObject({ total: 2, totalCustomsValue: 1000 });
        expect(await workbook()).toEqual([A]);
    });
});
