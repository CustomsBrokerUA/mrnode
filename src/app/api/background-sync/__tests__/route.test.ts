// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ flag: vi.fn(), access: vi.fn(), find: vi.fn(), record: vi.fn(), status: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'synthetic@example.invalid' } }) }));
vi.mock('@/lib/db', () => ({ db: { company: { findUnique: mocks.find } } }));
vi.mock('@/lib/company-access', () => ({ getActiveCompanyWithAccess: mocks.access }));
vi.mock('@/lib/background-sync-worker', () => ({
    getBackgroundSyncStatus: mocks.status,
    recordBackgroundSyncPresence: mocks.record,
    isBackgroundSyncEnabled: mocks.flag,
}));
import { GET, POST } from '../route';
const endpoint = 'https://example.invalid/api/background-sync';

beforeEach(() => {
    vi.resetAllMocks();
    mocks.flag.mockReturnValue(true);
    mocks.status.mockResolvedValue({ enabled: true, status: 'syncing' });
    mocks.find.mockResolvedValue({ isActive: true, deletedAt: null, customsToken: 'test-only' });
});

it('leaves legacy behavior unchanged while the feature is off', async () => {
    mocks.flag.mockReturnValue(false);
    const response = await POST(new Request(endpoint, { method: 'POST' }));
    expect(await response.json()).toEqual({ enabled: false });
    expect(mocks.access).not.toHaveBeenCalled();
});

it('rejects cross-origin and unauthenticated presence without enqueueing', async () => {
    const request = new Request(endpoint, { method: 'POST', headers: { origin: 'https://other.invalid' } });
    expect((await POST(request)).status).toBe(403);
    expect(mocks.access).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue({ success: false });
    expect((await POST(new Request(endpoint, { method: 'POST' }))).status).toBe(401);
    expect(mocks.record).not.toHaveBeenCalled();
});

it('writes presence only for the session company and ignores a posted company override', async () => {
    mocks.access.mockResolvedValue({ success: true, companyId: 'session-company', role: 'MEMBER' });
    const request = new Request(endpoint, { method: 'POST', body: JSON.stringify({ companyId: 'other-company' }) });
    const result = await POST(request);
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith('session-company', 'test-only');
    expect(mocks.status).toHaveBeenCalledExactlyOnceWith('session-company');
});

it('does not enqueue on read-only refresh or when a viewer is present', async () => {
    mocks.access.mockResolvedValue({ success: true, companyId: 'session-company', role: 'VIEWER' });
    expect((await POST(new Request(endpoint, { method: 'POST' }))).status).toBe(200);
    expect((await GET()).status).toBe(200);
    expect(mocks.status).toHaveBeenCalledTimes(2);
    expect(mocks.record).not.toHaveBeenCalled();
});
