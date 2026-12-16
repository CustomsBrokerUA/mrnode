// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { afterAll, expect, it, vi } from 'vitest';
import { DEFAULT_STATS_SETTINGS } from '@/lib/archive-card-settings';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth }));

const url = new URL(process.env.DATABASE_URL || 'postgresql://localhost:1/off');
const enabled = process.env.MRNODE_ARCHIVE_CARD_TEST_DB === '1' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/mrnode_archive_cards_test';
let db: typeof import('@/lib/db').db;
afterAll(async () => { if (db) await db.$disconnect(); });

it.runIf(enabled)('migrates without changing company data and isolates saved visibility by account', async () => {
    ({ db } = await import('@/lib/db'));
    const { getArchiveCardPreference, saveArchiveCardPreference } = await import('../archive-card-preferences');
    const legacySettings = { archiveStatsSettings: { total: false }, unrelated: 'keep' };
    await db.company.create({ data: { id: 'cards-co', edrpou: '12340001', name: 'Synthetic', syncSettings: legacySettings } });
    const a = { id: 'cards-a', email: 'a@example.invalid' };
    const b = { id: 'cards-b', email: 'b@example.invalid' };
    await db.user.createMany({ data: [a, b] });
    await db.userCompany.createMany({ data: [
        { userId: a.id, companyId: 'cards-co', role: 'OWNER' },
        { userId: b.id, companyId: 'cards-co', role: 'VIEWER' },
    ] });
    await db.declaration.create({ data: { id: 'cards-md', companyId: 'cards-co', mrn: 'SYNTHETIC-CARDS', date: new Date('2026-12-01') } });
    const snapshot = async () => Promise.all([db.company.findMany(), db.userCompany.findMany({ orderBy: { userId: 'asc' } }), db.declaration.findMany()]);
    const before = await snapshot();
    const deploy = () => execFileSync(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
        { env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 15000 });
    expect(deploy()).toContain('20261216191100_user_archive_card_preference');
    expect(deploy()).toContain('No pending migrations');
    expect(await db.userArchiveCardPreference.count()).toBe(0);
    auth.mockResolvedValue({ user: { ...b, activeCompanyId: 'cards-co' } });
    const cardsB = { ...DEFAULT_STATS_SETTINGS, customsValue: false };
    expect(await saveArchiveCardPreference(b.id, cardsB)).toEqual({ ok: true, settings: cardsB, persistent: true });
    auth.mockResolvedValue({ user: { ...b, activeCompanyId: null } });
    expect(await getArchiveCardPreference(b.id)).toMatchObject({ ok: true, settings: cardsB });
    auth.mockResolvedValue({ user: { ...a, activeCompanyId: 'cards-co' } });
    expect(await getArchiveCardPreference(a.id)).toMatchObject({ ok: true, settings: DEFAULT_STATS_SETTINGS });
    expect(await snapshot()).toEqual(before);
    await db.user.delete({ where: { id: b.id } });
    expect(await db.userArchiveCardPreference.count()).toBe(0);
}, 40000);
