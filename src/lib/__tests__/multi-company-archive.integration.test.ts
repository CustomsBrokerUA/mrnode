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
        await seed('hidden-ts-owned', own, '26TS999000000001X1', 1234);
        await seed('hidden-ts-shared', client, null, 777);
        await db.declarationSummary.update({ where: { declarationId: 'hidden-ts-shared' },
            data: { declarationType: '/  / ts', senderName: 'Лише TS' } });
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

    it('reads exact selected companies and statistics without a header company', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        await db.user.update({where:{id:user},data:{activeCompanyId:null}});
        try {
            const selected = [client,own];
            const read = (ids:string[]) => list(1,20,dates,'registeredDate','desc','list61',ids,true);
            const before = await read(selected);
            expect(before.declarations.map(row=>row.mrn).sort()).toEqual([A,B,C]);
            expect(await statistics(dates,'list61',selected,true)).toMatchObject({total:3,totalCustomsValue:600});
            expect(await read([])).toMatchObject({scopeUnavailable:true,total:0});
            expect(await read([...selected,foreign])).toMatchObject({scopeUnavailable:true,total:0});
            expect(await statistics(dates,'list61',[...selected,foreign],true)).toBeNull();
            await db.user.update({where:{id:user},data:{activeCompanyId:client}});
            expect((await read(selected)).declarations.map(row=>row.id)).toEqual(before.declarations.map(row=>row.id));
        } finally {
            await db.user.update({where:{id:user},data:{activeCompanyId:own}});
            vi.unstubAllEnvs();
        }
    });

    it('uses the same selected day for archive, statistics, suggestions, preview and workbook', async () => {
        const range = { dateFrom: '2026-11-26', dateTo: '2026-11-26' };
        const rows = [
            ['edge-before', own, '26UA123000000091A1', '2026-11-25T23:59:59.999Z'],
            ['edge-first', own, '26UA123000000092A1', '2026-11-26T00:00:00.000Z'],
            ['edge-last', client, '26UA123000000093A1', '2026-11-26T23:59:59.999Z'],
            ['edge-after', client, '26UA123000000094A1', '2026-11-27T00:00:00.000Z'],
        ] as const;
        const { getArchiveAutocompleteSuggestions } = await import('@/actions/declarations');
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        try {
            for (const [id, companyId, mrn, timestamp] of rows) {
                const date = new Date(timestamp);
                await db.declaration.create({ data: {
                    id, companyId, mrn, date, status: 'CLEARED', xmlData: detailXml(mrn, 10, 1),
                    summary: { create: { registeredDate: date, declarationType: 'ІМ 40 ДЕ',
                        customsValue: 10, senderName: id } },
                } });
            }
            for (const [selected, expected] of [
                [[own], rows.slice(1, 2)],
                [[own, client], rows.slice(1, 3)],
            ] as const) {
                for (const header of [null, own, client]) {
                    await db.user.update({ where: { id: user }, data: { activeCompanyId: header } });
                    const found = await list(1, 20, range, 'registeredDate', 'desc', 'list61', [...selected], true);
                    const mrns = expected.map(row => row[2]).sort();
                    expect(found.declarations.map(row => row.mrn).sort()).toEqual(mrns);
                    expect(await statistics(range, 'list61', [...selected], true))
                        .toMatchObject({ total: expected.length, totalCustomsValue: expected.length * 10 });
                    expect((await getArchiveAutocompleteSuggestions('consignor', 'edge-', range, [...selected], 10, false, true)).sort())
                        .toEqual(expected.map(row => row[0]).sort());

                    const params = new URLSearchParams({
                        ...range, scope: 'selected', companyIds: selected.join(','), columns: 'mrn', columnOrder: 'mrn',
                    });
                    const exportFile = () => download(new Request('http://localhost/api/archive/export-extended?' + params));
                    params.set('preview', '1');
                    const preview = await exportFile();
                    expect(preview.status).toBe(200);
                    const selection = await preview.json();
                    expect(selection).toMatchObject({ found: expected.length, ready: expected.length, skipped: 0 });
                    params.delete('preview');
                    params.set('expectedSelection', selection.selection);
                    params.set('expectedCounts', `${expected.length},${expected.length}`);
                    const response = await exportFile();
                    expect(response.status).toBe(200);
                    const book = new ExcelJS.Workbook();
                    await book.xlsx.load(await response.arrayBuffer());
                    const cells: string[] = [];
                    book.worksheets[0].eachRow((row, index) => { if (index > 1) cells.push(String(row.getCell(1).value)); });
                    expect(cells.sort()).toEqual(mrns);
                }
            }
        } finally {
            await db.declaration.deleteMany({ where: { id: { in: rows.map(row => row[0]) } } });
            await db.user.update({ where: { id: user }, data: { activeCompanyId: own } });
            vi.unstubAllEnvs();
        }
    });

    it('sorts merged companies by the displayed registration date before and after touching the arrow', async () => {
        const entries = [
            { id: 'sort-old', companyId: own, date: new Date('2026-01-04T10:00:00Z'), registered: new Date('2023-11-15T10:00:00Z') },
            { id: 'sort-middle', companyId: client, date: new Date('2024-01-04T10:00:00Z'), registered: null },
            { id: 'sort-new', companyId: client, date: new Date('2023-01-04T10:00:00Z'), registered: new Date('2026-05-10T10:00:00Z') },
        ];
        for (const { registered, ...entry } of entries) {
            await db.declaration.create({ data: {
                ...entry, mrn: 'SORT-ONLY-' + entry.id,
                summary: { create: { registeredDate: registered, declarationType: 'ІМ 40 ДЕ' } },
            } });
        }
        try {
            const search = { searchTerm: 'SORT-ONLY-' };
            const read = async (column: string | null, direction: 'asc' | 'desc') =>
                (await list(1, 20, search, column, direction, 'list61', scope)).declarations.map(row => row.id);
            const descending = ['sort-new', 'sort-middle', 'sort-old'];
            expect(await read(null, 'desc')).toEqual(descending);
            expect(await read(null, 'asc')).toEqual(descending);
            expect(await read('registeredDate', 'desc')).toEqual(descending);
            expect(await read('registeredDate', 'asc')).toEqual([...descending].reverse());
        } finally {
            await db.declaration.deleteMany({ where: { id: { in: entries.map(entry => entry.id) } } });
        }
    });

    it('sorts one company by displayed time within the same day and uses the stored date only if missing', async () => {
        const entries = [
            ['one-late', '2026-11-20T09:00:00Z', '2026-11-20T17:25:51Z'],
            ['one-early', '2026-11-20T18:00:00Z', '2026-11-20T11:59:43Z'],
            ['one-fallback', '2026-11-20T14:00:00Z', null],
        ] as const;
        for (const [id, date, registered] of entries) await db.declaration.create({ data: {
            id, companyId: own, mrn: 'TIME-ONLY-' + id, date: new Date(date),
            ...(registered ? { summary: { create: { registeredDate: new Date(registered) } } } : {}),
        } });
        try {
            const read = async (column: string | null, direction: 'asc' | 'desc') => {
                const results = await Promise.all([1, 2].map(n => list(n, 2,
                    { searchTerm: 'TIME-ONLY-' }, column, direction, 'list61', [own])));
                expect(results.map(r => r.total)).toEqual([3, 3]);
                return results.flatMap(r => r.declarations.map(row => row.id));
            };
            const desc = ['one-late', 'one-fallback', 'one-early'];
            expect(await read(null, 'desc')).toEqual(desc);
            expect(await read('registeredDate', 'asc')).toEqual([...desc].reverse());
            expect(await read('registeredDate', 'desc')).toEqual(desc);
        } finally {
            await db.declaration.deleteMany({ where: { id: { in: entries.map(entry => entry[0]) } } });
        }
    });

    it('makes archive/report sums and XLSX agree, without collapsing separate goods', async () => {
        expect(await statistics(dates, 'list61', scope)).toMatchObject({
            total: 3, totalCustomsValue: 600, totalInvoiceValue: 600, totalItems: 4, byStatus: { CLEARED: 3 },
            topRepresentatives: [{ name: 'Тестове представництво', count: 3, totalValue: 600 }],
            topHSCodes: [{ code: '0101000000', count: 3, totalValue: 600 }],
        });
        expect(await dashboard({ ...reportDates, companyIds: scope })).toBeNull();
        expect(await dashboard({ ...reportDates, companyIds: [own, client] })).toMatchObject({
            total: 3, totalCustomsValue: 600, totalInvoiceValueUah: 600, totalItems: 4,
            comparison: { lastPeriodCount: 1, lastPeriodValue: 40 },
        });
        expect((await workbook()).sort()).toEqual([A, B, B, C]);
    });

    it('keeps EE stored but omits them from search, archive, details and Excel despite old settings', async () => {
        const first = '26UA123000000012E1', second = '26UA123000000013E2';
        try {
            await seed('ee-own', own, first, 123456);
            await seed('ee-client', client, second, 654321);
            await db.declarationSummary.update({where:{declarationId:'ee-own'},data:{declarationType:'ІМ / 40 / ЕЕ'}});
            await db.declarationSummary.update({where:{declarationId:'ee-client'},data:{declarationType:'IM 40 ee'}});
            expect((await page()).total).toBe(3);
            expect((await list(1, 20, { searchTerm:first }, null, 'desc', 'list60', [own])).total).toBe(0);
            expect((await list(1, 20, { searchTerm:second }, null, 'desc', 'list61', scope)).total).toBe(0);
            expect(await details('ee-own')).toBeNull();
            expect((await raw(new Request('http://localhost'), {params:Promise.resolve({id:'ee-client'})})).status).toBe(404);
            expect(await workbook()).not.toEqual(expect.arrayContaining([first]));
            expect(await workbook([client])).not.toEqual(expect.arrayContaining([second]));
            expect(await db.declaration.count({where:{id:{in:['ee-own','ee-client']}}})).toBe(2);
        } finally {
            await db.declaration.deleteMany({where:{id:{in:['ee-own','ee-client']}}});
        }
    });

    it('omits TS for an exact search, one company and all companies, without deleting anything', async () => {
        const search = await list(1, 20, { searchTerm: '26TS999000000001X1' }, null, 'desc', 'list60', [own]);
        expect(search.total).toBe(0);
        expect(await statistics(dates, 'list61', [own])).toMatchObject({ total: 2, totalCustomsValue: 1000 });
        expect((await workbook([own])).sort()).toEqual([A]);
        expect(await details('hidden-ts-owned')).toBeNull();
        expect(await details('hidden-ts-shared')).toBeNull();
        expect(await db.declaration.count({ where: { id: { startsWith: 'hidden-ts-' } } })).toBe(2);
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
        expect(await list(1,20,dates,null,'desc','list61',[own,client],true))
            .toMatchObject({ declarations: [], total: 0, scopeUnavailable: true });
        expect(await dashboard({ ...reportDates, companyIds: [own, client] })).toBeNull();
        expect(await dashboard({ ...reportDates, companyIds: [own] })).toMatchObject({
            total: 2, totalCustomsValue: 1000,
        });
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
