// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyExcelPreset } from '@/lib/excel-preset';

const session = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock('@/auth', () => ({ auth: session.auth }));

const url = new URL(process.env.DATABASE_URL || 'postgresql://localhost:1/off');
const enabled = process.env.MRNODE_EXCEL_PREF_TEST_DB === '1' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/mrnode_excel_preferences_test';
const accountA = { id: 'excel-a', email: 'excel-a@example.invalid', passwordHash: 'fixture-only' };
const accountB = { id: 'excel-b', email: 'excel-b@example.invalid', passwordHash: 'fixture-only' };
const demo = { id: 'excel-demo', email: 'test@gmail.com', passwordHash: 'fixture-only' };
let db: typeof import('@/lib/db').db;
let preferences: typeof import('../excel-preferences');
const setAccount = (user: Pick<typeof accountA, 'id' | 'email'>, device = 'phone') =>
    session.auth.mockResolvedValue({ user, expires: device });

describe.runIf(enabled)('Excel preferences across devices on migrated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('@/lib/db'));
        preferences = await import('../excel-preferences');
        await db.user.createMany({ data: [accountA, accountB, demo] });
        await db.company.create({ data: { id: 'excel-company', edrpou: '12345670', name: 'Synthetic' } });
        await db.userCompany.create({ data: { userId: accountA.id, companyId: 'excel-company', role: 'OWNER' } });
        await db.declaration.create({ data: {
            id: 'excel-md', companyId: 'excel-company', mrn: 'SYNTH-EXCEL-1', date: new Date('2026-11-20T10:00:00Z'),
        } });
    });
    afterAll(async () => { if (db) await db.$disconnect(); });

    it('applies the new migration without changing existing user, access or declaration records', async () => {
        const snapshot = async () => ({
            users: await db.user.findMany({ orderBy: { id: 'asc' } }),
            access: await db.userCompany.findMany({ orderBy: { userId: 'asc' } }),
            companies: await db.company.findMany({ orderBy: { id: 'asc' } }),
            declarations: await db.declaration.findMany({ orderBy: { id: 'asc' } }),
        });
        const before = await snapshot();
        const deploy = () => execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
            { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 15000 });
        expect(deploy()).toContain('20261210053000_user_excel_preferences');
        expect(await snapshot()).toEqual(before);
        expect(deploy()).toContain('No pending migrations');
        expect(await db.userExcelPreference.count()).toBe(0);
    }, 35000);

    it('uses phone changes on desktop but never on another account or the shared demo', async () => {
        setAccount(accountA);
        const a = await preferences.saveExcelPreference({ columns: ['mrn', 'consignee'], order: ['consignee', 'mrn'] });
        expect(a).toMatchObject({ ok: true, preset: { columns: ['consignee', 'mrn'] } });
        setAccount(accountA, 'desktop');
        const desktop = await preferences.getExcelPreference();
        expect(desktop).toEqual(a);
        if (!desktop.ok || !desktop.preset) throw Error('Missing account preset');
        const params = new URLSearchParams({ dateFrom: '2026-11-20', companyIds: 'excel-company' });
        applyExcelPreset(params, desktop.preset);
        expect(params.get('columns')).toBe('consignee,mrn');
        expect(params.get('columnOrder')?.split(',').slice(0, 2)).toEqual(['consignee', 'mrn']);
        expect(params.get('companyIds')).toBe('excel-company');
        expect(params.get('dateFrom')).toBe('2026-11-20');
        setAccount(accountB, 'desktop');
        expect(await preferences.getExcelPreference()).toEqual({ ok: true, storage: 'account', preset: null });
        expect(await preferences.saveExcelPreference({ columns: ['mdNumber'], order: ['mdNumber'] })).toMatchObject({ ok: true });
        setAccount(demo);
        expect(await preferences.saveExcelPreference({ columns: ['mrn'], order: ['mrn'] })).toMatchObject({ ok: true, storage: 'browser' });
        expect(await db.userExcelPreference.count()).toBe(2);
        // Deleting the fixture with no shared company removes only its own preset.
        await db.user.delete({ where: { id: accountB.id } });
        expect(await db.userExcelPreference.count()).toBe(1);
        setAccount(accountA);
        expect(await preferences.getExcelPreference()).toEqual(desktop);
    });
});
