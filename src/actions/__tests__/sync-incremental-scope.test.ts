// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ auth: vi.fn(), membership: vi.fn(), history: vi.fn(), sync: vi.fn() }));
vi.mock('@/auth', () => ({ auth: m.auth }));
vi.mock('@/lib/db', () => ({ db: {
    userCompany: { findFirst: m.membership },
    syncHistory: { findFirst: m.history },
} }));
vi.mock('@/actions/sync', () => ({ syncDeclarations: m.sync }));
import { syncFromLastSync } from '@/actions/sync-incremental';

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', undefined);
    m.auth.mockResolvedValue({ user: { id: 'user', email: 'test@example.invalid', activeCompanyId: 'a' } });
    m.membership.mockResolvedValue({ companyId: 'b' });
    m.history.mockResolvedValue({ createdAt: new Date(Date.now() - 86_400_000) });
    m.sync.mockResolvedValue({ success: true, newGuids: [] });
});
afterEach(() => vi.unstubAllEnvs());

it('uses the same selected company for history and the subsequent request', async () => {
    expect(await syncFromLastSync('b')).toHaveProperty('success', true);
    expect(m.membership).toHaveBeenCalledWith(expect.objectContaining({
        where: expect.objectContaining({ userId: 'user', companyId: 'b', isActive: true,
            role: { in: ['OWNER', 'MEMBER'] }, company: { isActive: true, deletedAt: null } }),
    }));
    expect(m.history).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ companyId: 'b' }) }));
    expect(m.sync).toHaveBeenCalledExactlyOnceWith('60.1', expect.any(Date), expect.any(Date), 'b');
});

it('does not read history or start work for a missing membership', async () => {
    m.membership.mockResolvedValue(null);
    expect(await syncFromLastSync('b')).toHaveProperty('error');
    expect(m.history).not.toHaveBeenCalled();
    expect(m.sync).not.toHaveBeenCalled();
});

it('does not start manual work in automatic mode or from the demo', async () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    expect(await syncFromLastSync('b')).toHaveProperty('error');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    m.auth.mockResolvedValue({ user: { id: 'DEMO', email: 'test@gmail.com' } });
    expect(await syncFromLastSync('b')).toHaveProperty('error');
    expect(m.membership).not.toHaveBeenCalled();
    expect(m.sync).not.toHaveBeenCalled();
});
