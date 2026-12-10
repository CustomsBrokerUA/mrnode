import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getExcelPreference, saveExcelPreference } from '../excel-preferences';
import { applyExcelPreset, readBrowserExcelPreset } from '@/lib/excel-preset';

type Stored = { columns: string[]; order: string[] };
const fake = vi.hoisted(() => ({ auth: vi.fn(), find: vi.fn(), upsert: vi.fn() }));
vi.mock('@/auth', () => ({ auth: fake.auth }));
vi.mock('@/lib/db', () => ({ db: { userExcelPreference: { findUnique: fake.find, upsert: fake.upsert } } }));

const first = { columns: ['mrn', 'consignee'], order: ['consignee', 'mrn'] };
const other = { columns: ['mdNumber'], order: ['mdNumber'] };
const user = (id: string, email = 'user@example.invalid') => ({ user: { id, email } });

beforeEach(() => {
    vi.resetAllMocks();
    const users = new Map<string, Stored>();
    fake.find.mockImplementation(async ({ where }) => users.get(where.userId) ?? null);
    fake.upsert.mockImplementation(async ({ where, update }) => {
        users.set(where.userId, update);
        return update;
    });
});

describe('account Excel template', () => {
    it('loads selection and order in another session of the same account but not in another account', async () => {
        fake.auth.mockResolvedValueOnce(user('a')).mockResolvedValueOnce(user('a'))
            .mockResolvedValueOnce(user('b')).mockResolvedValueOnce(user('b')).mockResolvedValueOnce(user('a'));
        expect(await saveExcelPreference(first)).toMatchObject({
            ok: true, storage: 'account', preset: { columns: ['consignee', 'mrn'] },
        });
        const fromAnotherDevice = await getExcelPreference();
        expect(fromAnotherDevice).toMatchObject({ ok: true, preset: { columns: ['consignee', 'mrn'] } });
        expect(await getExcelPreference()).toEqual({ ok: true, storage: 'account', preset: null });
        expect(await saveExcelPreference(other)).toMatchObject({ ok: true, preset: { columns: ['mdNumber'] } });
        expect(await getExcelPreference()).toEqual(fromAnotherDevice);
        if (!fromAnotherDevice.ok || !fromAnotherDevice.preset) throw new Error('Template missing');
        const query = new URLSearchParams({ dateFrom: '2026-11-01', companyIds: 'synthetic-company' });
        applyExcelPreset(query, fromAnotherDevice.preset);
        expect(query.get('columns')).toBe('consignee,mrn');
        expect(query.get('columnOrder')?.split(',').slice(0, 2)).toEqual(['consignee', 'mrn']);
        expect(query.get('companyIds')).toBe('synthetic-company');
        expect(query.get('dateFrom')).toBe('2026-11-01');
    });

    it.each([
        { columns: [], order: [] },
        { columns: ['unrecognized-column'], order: ['unrecognized-column'] },
        { columns: ['mrn', 'mrn'], order: ['mrn'] },
        { columns: ['mrn'], order: ['mrn', 'mrn'] },
        { columns: ['mrn'], order: 'mrn' },
    ])('does not persist invalid selection %j', async input => {
        fake.auth.mockResolvedValue(user('a'));
        expect(await saveExcelPreference(input)).toMatchObject({ ok: false });
        expect(fake.upsert).not.toHaveBeenCalled();
    });

    it('does not read or save a shared server template for demo or signed-out visitors', async () => {
        fake.auth.mockResolvedValue(user('demo-id', 'test@gmail.com'));
        expect(await saveExcelPreference(other)).toMatchObject({ ok: true, storage: 'browser' });
        expect(await getExcelPreference()).toEqual({ ok: true, storage: 'browser', preset: null });
        fake.auth.mockResolvedValue(null);
        expect(await saveExcelPreference(other)).toMatchObject({ ok: false });
        expect(await getExcelPreference()).toMatchObject({ ok: false });
        expect(fake.find).not.toHaveBeenCalled();
        expect(fake.upsert).not.toHaveBeenCalled();
    });

    it('does not treat a database error as an empty or saved template', async () => {
        fake.auth.mockResolvedValue(user('a'));
        fake.find.mockRejectedValue(new Error('Database unavailable'));
        fake.upsert.mockRejectedValue(new Error('Database unavailable'));
        expect(await getExcelPreference()).toMatchObject({ ok: false, error: expect.stringContaining('завантажити') });
        expect(await saveExcelPreference(other)).toMatchObject({ ok: false, error: expect.stringContaining('зберегти') });
    });
});

it('reads existing browser values, deduplicates order and ignores unknown columns without changing storage', () => {
    const values: Record<string, string> = {
        exportColumns: JSON.stringify({ goodsCount: false, mrn: true, bogus: true }),
        exportColumnOrder: JSON.stringify(['mrn', 'goodsCount', 'mrn', 'bogus']),
    };
    const preset = readBrowserExcelPreset({ getItem: key => values[key] });
    expect(preset.order.slice(0, 2)).toEqual(['mrn', 'goodsCount']);
    expect(preset.columns[0]).toBe('mrn');
    expect(preset.columns).not.toContain('bogus');
    expect(preset.columns).not.toContain('goodsCount');
    expect(readBrowserExcelPreset({ getItem: () => 'malformed' }).columns).toContain('mrn');
});
