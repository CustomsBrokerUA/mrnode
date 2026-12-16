import { beforeEach, expect, it, vi } from 'vitest';
import { getArchiveCardPreference, saveArchiveCardPreference } from '../archive-card-preferences';
import { DEFAULT_STATS_SETTINGS, type ArchiveCardSettings } from '@/lib/archive-card-settings';

const fake = vi.hoisted(() => ({ auth: vi.fn(), find: vi.fn(), upsert: vi.fn() }));
vi.mock('@/auth', () => ({ auth: fake.auth }));
vi.mock('@/lib/db', () => ({
    db: { userArchiveCardPreference: { findUnique: fake.find, upsert: fake.upsert } },
}));

const user = (id: string, activeCompanyId: string, email = 'test@example.invalid') => ({ user: { id, activeCompanyId, email } });
const cards = { ...DEFAULT_STATS_SETTINGS, total: false, topConsignors: true };

beforeEach(() => {
    vi.resetAllMocks();
    const preferences = new Map<string, { settings: ArchiveCardSettings }>();
    fake.find.mockImplementation(async ({ where }) => preferences.get(where.userId) ?? null);
    fake.upsert.mockImplementation(async ({ where, update }) => preferences.set(where.userId, update));
});

it('remembers one account across companies and sessions but not a colleague', async () => {
    fake.auth.mockResolvedValueOnce(user('alice', 'a')).mockResolvedValueOnce(user('alice', 'b')).mockResolvedValueOnce(user('bob', 'a'));
    expect(await saveArchiveCardPreference('alice', cards)).toEqual({ ok: true, persistent: true, settings: cards });
    expect(await getArchiveCardPreference('alice')).toEqual({ ok: true, persistent: true, settings: cards });
    expect(await getArchiveCardPreference('bob')).toEqual({ ok: true, persistent: true, settings: DEFAULT_STATS_SETTINGS });
});

it('refuses old-tab requests for a different or signed-out account', async () => {
    fake.auth.mockResolvedValueOnce(user('bob', 'a')).mockResolvedValueOnce(user('bob', 'a')).mockResolvedValueOnce(null);
    expect(await saveArchiveCardPreference('alice', cards)).toMatchObject({ ok: false });
    expect(await getArchiveCardPreference('alice')).toMatchObject({ ok: false });
    expect(await saveArchiveCardPreference('alice', cards)).toMatchObject({ ok: false });
    expect(fake.find).not.toHaveBeenCalled();
    expect(fake.upsert).not.toHaveBeenCalled();
});

it.each([null, {}, { ...cards, unknown: true }, { ...cards, total: 'false' }, [cards]])('rejects invalid card payload %j', async payload => {
    fake.auth.mockResolvedValue(user('alice', 'a'));
    expect(await saveArchiveCardPreference('alice', payload)).toMatchObject({ ok: false });
    expect(fake.upsert).not.toHaveBeenCalled();
});

it('keeps public demo choices out of shared data', async () => {
    fake.auth.mockResolvedValue(user('demo', 'demo-company', 'test@gmail.com'));
    expect(await saveArchiveCardPreference('demo', cards)).toMatchObject({ ok: true, persistent: false, settings: cards });
    expect(await getArchiveCardPreference('demo')).toMatchObject({ ok: true, persistent: false, settings: DEFAULT_STATS_SETTINGS });
    expect(fake.find).not.toHaveBeenCalled();
    expect(fake.upsert).not.toHaveBeenCalled();
});

it('reports failed reads and saves without asserting success', async () => {
    fake.auth.mockResolvedValue(user('alice', 'a'));
    fake.find.mockRejectedValue(new Error('DB unavailable'));
    fake.upsert.mockRejectedValue(new Error('DB unavailable'));
    expect(await getArchiveCardPreference('alice')).toMatchObject({ ok: false });
    expect(await saveArchiveCardPreference('alice', cards)).toMatchObject({ ok: false });
});
