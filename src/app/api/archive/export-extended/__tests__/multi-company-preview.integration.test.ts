// @vitest-environment node
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';

const user = 'preview-user', email = 'preview-fixture@example.invalid';
const own = 'preview-own', client = 'preview-client', foreign = 'preview-foreign';
const shared = '26UA000000000001XX', personal = '26UA000000000002XX';
const pending = '26UA000000000003XX';

vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({
    auth: async () => ({ user: { id: 'preview-user', email: 'preview-fixture@example.invalid' } }),
}));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: async () => 40 }));

const url = new URL(process.env.DATABASE_URL || 'postgresql://localhost:1/off');
const enabled = process.env.MRNODE_MULTI_EXCEL_PREVIEW_TEST_DB === '1' &&
    url.hostname === '127.0.0.1' && url.pathname === '/mrnode_excel_preview_test' && url.username === 'mrnode_test';

let db: typeof import('@/lib/db').db;
let route: typeof import('../route').GET;
const range = { dateFrom: '2026-11-20', dateTo: '2026-11-20' };
const csv = (ids: string[]) => ids.join(',');
const call = (ids: string[], args: Record<string, string> = {}) => {
    const query = new URLSearchParams({ ...range, companyIds: csv(ids), columns: 'mrn', columnOrder: 'mrn', ...args });
    return route(new Request('http://localhost/api/archive/export-extended?' + query));
};
const preview = (ids: string[]) => call(ids, { preview: '1' });
const confirm = (ids: string[], selection: string, counts: string) => call(ids, { expectedCounts: counts, expectedSelection: selection });

async function cells(response: Response) {
    expect(response.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    const rows: string[] = [];
    workbook.worksheets[0].eachRow((row, number) => { if (number > 1) rows.push(String(row.getCell(1).value)); });
    return rows.sort();
}

function xml(mrn: string, goods: number) {
    return `<ccd><MRN>${mrn}</MRN><ccd_22_01>UAH</ccd_22_01>${Array.from({ length: goods }, (_, i) =>
        `<ccd_goods><ccd_32_01>${i + 1}</ccd_32_01><ccd_42_01>10</ccd_42_01></ccd_goods>`).join('')}</ccd>`;
}

async function seed(id: string, companyId: string, mrn: string, goods: number, stamp = '2026-11-20T13:00:00Z') {
    const date = new Date(stamp);
    await db.declaration.create({ data: { id, companyId, mrn, date, status: 'CLEARED',
        xmlData: goods ? xml(mrn, goods) : null,
        summary: { create: { registeredDate: date, declarationType: 'ІМ 40 АА', currency: 'UAH', totalItems: goods } },
    } });
}

describe.runIf(enabled)('expanded Excel preview via the export route on isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('@/lib/db'));
        ({ GET: route } = await import('../route'));
        await db.company.createMany({ data: [own, client, foreign].map((id, index) => ({
            id, edrpou: `1234567${index}`, name: id,
        })) });
        await db.user.create({ data: { id: user, email, passwordHash: 'synthetic', activeCompanyId: own,
            companies: { create: [{ companyId: own, role: 'OWNER' }, { companyId: client, role: 'VIEWER' }] } } });
        await seed('preview-own-copy', own, shared, 0);
        await seed('preview-client-full', client, shared, 2);
        await seed('preview-own-full', own, personal, 1, '2026-11-20T23:59:59.999Z');
        await seed('preview-ts-own', own, '26TS999000000002X2', 1);
        await seed('preview-ts-client', client, '26TS999000000003X3', 1);
        await seed('preview-client-pending', client, pending, 0);
        await seed('preview-foreign-full', foreign, '26UA000000000004XX', 1);
        await seed('preview-outside-day', client, '26UA000000000005XX', 1, '2026-11-21T00:00:00Z');
    });
    afterEach(() => { vi.unstubAllEnvs(); });
    afterAll(async () => { if (db) await db.$disconnect(); });

    it('leaves direct export available but does not expand the historical one-company pilot', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '0');
        expect((await preview([client])).status).toBe(404);
        expect(await cells(await call([client]))).toEqual([shared, shared]);
    });

    it('previews one non-active company or a combined selection without changing the direct workbook', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        const single = await preview([client]);
        expect(single.headers.get('cache-control')).toBe('private, no-store');
        const singleCounts = await single.json();
        expect(singleCounts).toMatchObject({ found: 2, ready: 1, skipped: 1, selection: expect.stringMatching(/^[a-f0-9]{64}$/) });
        expect(await cells(await confirm([client], singleCounts.selection, '2,1'))).toEqual([shared, shared]);
        const both = await (await preview([own, client])).json();
        expect(both).toMatchObject({ found: 3, ready: 2, skipped: 1 });
        expect(await cells(await confirm([own, client], both.selection, '3,2'))).toEqual([shared, shared, personal]);
        expect(await cells(await call([own, client]))).toEqual([shared, shared, personal]);
    });

    it('requires the exact same authorized scope in preview and download and rejects changed filters', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        expect((await preview([foreign])).status).toBe(403);
        expect((await preview([own, client, foreign])).status).toBe(403);
        const p = await (await preview([own, client])).json();
        expect((await call([own, client], { expectedCounts: '3,2' })).status).toBe(409);
        expect((await call([own, client], { expectedCounts: '3,2', expectedSelection: p.selection, searchTerm: '26UA' })).status).toBe(409);
        await db.userCompany.update({ where: { userId_companyId: { userId: user, companyId: client } }, data: { isActive: false } });
        try {
            expect((await confirm([own, client], p.selection, '3,2')).status).toBe(403);
            expect((await preview([client])).status).toBe(403);
            expect(await cells(await call([own, client]))).toEqual([personal]);
        } finally {
            await db.userCompany.update({ where: { userId_companyId: { userId: user, companyId: client } }, data: { isActive: true } });
        }
    });

    it('keeps selected preview and download identical without a header company', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        await db.user.update({where:{id:user},data:{activeCompanyId:null}});
        try {
            expect((await call([], {scope:'selected',preview:'1'})).status).toBe(400);
            expect((await call([client,foreign], {scope:'selected',preview:'1'})).status).toBe(403);
            const response = await call([client,own], {scope:'selected',preview:'1'});
            expect(response.status).toBe(200);
            const p = await response.json();
            expect(p).toMatchObject({found:3,ready:2,skipped:1});
            await db.user.update({where:{id:user},data:{activeCompanyId:client}});
            expect(await cells(await call([own,client], {scope:'selected',expectedSelection:p.selection,expectedCounts:'3,2'})))
                .toEqual([shared,shared,personal]);
            await db.userCompany.update({where:{userId_companyId:{userId:user,companyId:client}},data:{isActive:false}});
            expect((await call([client,own], {scope:'selected',expectedSelection:p.selection,expectedCounts:'3,2'})).status).toBe(403);
        } finally {
            await db.userCompany.update({where:{userId_companyId:{userId:user,companyId:client}},data:{isActive:true}});
            await db.user.update({where:{id:user},data:{activeCompanyId:own}});
        }
    });

    it('rejects a different winning row even when found and ready counts have not changed', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        const before = await (await preview([own, client])).json();
        await db.declaration.update({ where: { id: 'preview-client-full' }, data: { xmlData: null } });
        await db.declaration.update({ where: { id: 'preview-own-copy' }, data: { xmlData: xml(shared, 1) } });
        try {
            const after = await (await preview([own, client])).json();
            expect(after).toMatchObject({ found: 3, ready: 2, skipped: 1 });
            expect(after.selection).not.toBe(before.selection);
            expect((await confirm([own, client], before.selection, '3,2')).status).toBe(409);
        } finally {
            await db.declaration.update({ where: { id: 'preview-own-copy' }, data: { xmlData: null } });
            await db.declaration.update({ where: { id: 'preview-client-full' }, data: { xmlData: xml(shared, 2) } });
        }
    });
});
