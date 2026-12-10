// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'archive-fixture-user', email: 'archive-test@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyWithAccess: async () => ({ success: true, companyId: 'archive-fixture-pilot', role: 'OWNER' }),
    filterAllowedCompanyIds: async (ids: string[]) => ids.filter(id => id === 'archive-fixture-pilot'),
}));

const url = new URL(process.env.DATABASE_URL || 'postgresql://localhost:1/off');
const enabled = process.env.MRNODE_ARCHIVE_PILOT_TEST_DB === '1' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/mrnode_archive_test';
let db: typeof import('@/lib/db').db;
let list: typeof import('@/actions/declarations').getDeclarationsPaginated;
let get: typeof import('@/app/api/archive/form/[id]/route').GET;
const own = 'archive-fixture-pilot', other = 'archive-fixture-other', user = 'archive-fixture-user';

describe.runIf(enabled)('pilot archive on isolated PostgreSQL', () => {
    beforeAll(async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', '0012345600');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', '');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2030-01-01T00:00:00Z');
        vi.stubEnv('MRNODE_ARCHIVE_FORM_PILOT_DISABLED', '');
        ({ db } = await import('@/lib/db'));
        ({ getDeclarationsPaginated: list } = await import('@/actions/declarations'));
        ({ GET: get } = await import('@/app/api/archive/form/[id]/route'));

        await db.company.createMany({ data: [
            { id: own, edrpou: '0012345600', name: 'Вигаданий пілот' },
            { id: other, edrpou: '0012345601', name: 'Окрема компанія' },
        ] });
        await db.user.create({ data: { id: user, email: 'archive-test@example.invalid',
            passwordHash: 'no-login-needed', activeCompanyId: own,
            companies: { create: [{ companyId: own }, { companyId: other }] } } });
        const newest = new Date('2026-11-30T12:00:00Z');
        const oldest = new Date('2025-11-30T12:00:00Z');
        await db.declaration.createMany({ data: Array.from({ length: 651 }, (_, i) => ({
            id: 'archive-new-' + i, date: newest, companyId: own, mrn: 'NEW-' + i, status: 'CLEARED',
        })) });
        const xmlData = '<ccd><MRN>26UA-TEST-OLD</MRN><ccd_goods><ccd_32_01>1</ccd_32_01><ccd_31_01>Тестовий папір</ccd_31_01>' +
            '<ccd_33_01>0480405000</ccd_33_01><ccd_goods_pay><ccd_47_code>020</ccd_47_code><ccd_47_sum>0</ccd_47_sum></ccd_goods_pay></ccd_goods></ccd>';
        await db.declaration.create({ data: { id: 'archive-old', date: oldest, companyId: own, mrn: '26UA-TEST-OLD', xmlData, status: 'CLEARED',
            summary: { create: { senderName: 'Унікальний постачальник', declarationType: 'ІМ 40 АА' } } } });
        await db.declaration.create({ data: { id: 'archive-other', date: oldest, companyId: other, mrn: '26UA-TEST-OLD', xmlData, status: 'CLEARED' } });
    });
    afterAll(async () => {
        vi.unstubAllEnvs();
        if (db) await db.$disconnect();
    });
    it('finds the old record across the company before pagination, not by reading any XML', async () => {
        const first = await list(1, 20, {}, null, 'desc', 'list61');
        expect(first.total).toBe(652);
        expect(first.declarations.map(row => row.id)).not.toContain('archive-old');
        for (const searchTerm of ['26UA-TEST-OLD', 'унікальний постачальник']) {
            const hit = await list(1, 20, { searchTerm }, null, 'desc', 'list61');
            expect(hit.total).toBe(1);
            expect(hit.declarations[0].id).toBe('archive-old');
            expect(hit.declarations[0]).not.toHaveProperty('xmlData');
        }
    });
    it('serves the selected form only for the active pilot company, including when user has access to another', async () => {
        const request = new Request('http://localhost/api/archive/form/row');
        const read = (id: string) => get(request, { params: Promise.resolve({ id }) });
        const res = await read('archive-old');
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ boxes: { A: ['26UA-TEST-OLD'], '31': ['Тестовий папір'],
            '32': ['1'], '33': ['0480405000'], '47': ['020 · Сума: 0'] } });
        expect((await read('archive-other')).status).toBe(404);
        await db.user.update({ where: { id: user }, data: { activeCompanyId: other } });
        expect((await read('archive-old')).status).toBe(404);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2020-01-01T00:00:00Z');
        expect((await read('archive-old')).status).toBe(404);
    });
    it('opens rollout archive and PDF only while company access is active', async () => {
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        vi.stubEnv('MRNODE_PDF_ROLLOUT_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
        const { canDownloadDeclarationPdf, getDeclarationPdfSource } = await import('@/lib/declaration-pdf/archive-source');
        const { isReportDatesFiltersPilot } = await import('@/lib/report-dates-filters-pilot');
        const { GET: getPdf } = await import('@/app/api/archive/pdf/[id]/route');
        await db.user.update({ where: { id: user }, data: { activeCompanyId: own } });
        await db.userCompany.update({ where: { userId_companyId: { userId: user, companyId: own } }, data: { role: 'VIEWER' } });
        const request = new Request('http://localhost/filter');
        const input = { params: Promise.resolve({ id: 'archive-old' }) };
        expect((await get(request, input)).status).toBe(200);
        expect(await isReportDatesFiltersPilot([own])).toBe(true);
        expect(await canDownloadDeclarationPdf('archive-old')).toBe(true);
        expect(await getDeclarationPdfSource('archive-old')).toMatchObject({ mrn: '26UA-TEST-OLD' });
        const pdf = await getPdf(request, input);
        expect(pdf.status).toBe(200);
        expect(pdf.headers.get('Content-Type')).toBe('application/pdf');
        expect(Buffer.from(await pdf.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
        expect(await canDownloadDeclarationPdf('archive-new-0')).toBe(false); // no full data

        await db.userCompany.update({ where: { userId_companyId: { userId: user, companyId: own } }, data: { isActive: false } });
        expect((await get(request, input)).status).toBe(404);
        expect(await isReportDatesFiltersPilot([own])).toBe(false);
        expect(await canDownloadDeclarationPdf('archive-old')).toBe(false);
        expect((await getPdf(request, input)).status).toBe(404);
        expect(await canDownloadDeclarationPdf('archive-other')).toBe(true); // separate active membership
    });

});
