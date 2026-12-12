import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getAccountDeletionImpact } from './user';

const fixture = vi.hoisted(() => ({ auth: vi.fn(), findUnique: vi.fn(), count: vi.fn() }));
vi.mock('@/auth', () => ({ auth: fixture.auth }));
// The read-only preview does not acquire the destructive action's database lock.
vi.mock('@/lib/deleted-declarations', () => ({ lockDeclarationChanges: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { user: { findUnique: fixture.findUnique }, userCompany: { count: fixture.count } } }));

beforeEach(() => {
    vi.resetAllMocks();
    fixture.auth.mockResolvedValue({ user: { email: 'owner@example.invalid' } });
    fixture.findUnique.mockResolvedValue({ id: 'owner-1' });
});

describe('account deletion preview', () => {
    it.each([null, { user: { email: 'test@gmail.com' } }])('does not read ownership without a non-demo session (%s)', async (session) => {
        fixture.auth.mockResolvedValue(session);
        expect(await getAccountDeletionImpact()).toEqual({ ok: false });
        expect(fixture.findUnique).not.toHaveBeenCalled();
        expect(fixture.count).not.toHaveBeenCalled();
    });

    it('counts only sole ownership of the current account and returns no company records', async () => {
        fixture.count.mockResolvedValue(2);
        expect(await getAccountDeletionImpact()).toEqual({ ok: true, soleOwnerCount: 2 });
        expect(fixture.findUnique).toHaveBeenCalledWith({ where: { email: 'owner@example.invalid' }, select: { id: true } });
        expect(fixture.count).toHaveBeenCalledWith({
            where: {
                userId: 'owner-1', role: 'OWNER',
                company: { userCompanies: { none: { role: 'OWNER', userId: { not: 'owner-1' } } } },
            },
        });
    });

    it('does not expose a database error or treat it as zero companies', async () => {
        fixture.count.mockRejectedValue(new Error('private DB error'));
        expect(await getAccountDeletionImpact()).toEqual({ ok: false });
    });
});

it('does not query ownership after the signed-in profile is missing', async () => {
    fixture.findUnique.mockResolvedValue(null);
    expect(await getAccountDeletionImpact()).toEqual({ ok: false });
    expect(fixture.count).not.toHaveBeenCalled();
});
