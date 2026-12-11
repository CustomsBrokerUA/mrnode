// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
const m = vi.hoisted(() => ({ context: vi.fn(), row: vi.fn() }));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormContext: m.context }));
vi.mock('@/lib/db', () => ({ db: { declaration: { findFirst: m.row } } }));
import { archiveVisibleDeclaration } from '@/lib/archive-visibility';
import { GET } from './route';
const req = new Request('http://localhost/api/archive/form/row-id');
const get = (id = 'row-id') => GET(req, { params: Promise.resolve({ id }) });

describe('archive form API', () => {
    beforeEach(() => vi.resetAllMocks());
    it('does not touch records outside pilot scope', async () => {
        m.context.mockResolvedValue(null);
        expect((await get()).status).toBe(404);
        expect(m.row).not.toHaveBeenCalled();
    });
    it('constrains declaration by server-selected company, not only the record ID', async () => {
        const companyWhere = { isActive: true, userCompanies: { some: { isActive: true } } };
        m.context.mockResolvedValue({ companyId: 'allowed', companyWhere });
        m.row.mockResolvedValue(null);
        expect((await get('foreign-record')).status).toBe(404);
        expect(m.row).toHaveBeenCalledWith({
            where: { id: 'foreign-record', ...archiveVisibleDeclaration, companyId: 'allowed', company: { is: companyWhere } },
            select: { xmlData: true },
        });
    });
    it('returns only display boxes, privately and without caching', async () => {
        m.context.mockResolvedValue({ companyId: 'allowed', companyWhere: {} });
        m.row.mockResolvedValue({ xmlData: '<ccd><ccd_07_04>TEST</ccd_07_04><private>not needed</private></ccd>' });
        const r = await get();
        expect(r.headers.get('cache-control')).toBe('private, no-store');
        expect(await r.json()).toEqual({ boxes: { '7': ['TEST'] } });
    });
});
