// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ identity: vi.fn(), access: vi.fn(), selectedAccess: vi.fn(), find: vi.fn(), count: vi.fn(), record: vi.fn(), status: vi.fn(), start: vi.fn(), tick: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: mocks.identity }));
vi.mock('@/lib/db', () => ({ db: { company: { findFirst: mocks.find, count: mocks.count } } }));
vi.mock('@/lib/company-access', () => ({ getActiveCompanyWithAccess: mocks.access, checkCompanyAccess: mocks.selectedAccess }));
vi.mock('@/lib/background-sync-worker', () => ({
    getBackgroundSyncStatus: mocks.status,
    recordBackgroundSyncPresence: mocks.record,
    startBackgroundSyncWorker: mocks.start,
    runBackgroundSyncTick: mocks.tick,
}));
import { register } from '@/instrumentation';
import { GET, POST } from '../route';
const demoExclusion = { userCompanies: {
    some: { isActive: true, user: { email: 'test@gmail.com' } },
    none: { isActive: true, user: { email: { not: 'test@gmail.com' } } },
} };
const endpoint = 'https://example.invalid/api/background-sync';
const allowedCode = '0123456789';
const testCompany = { id: 'session-company', edrpou: allowedCode, isActive: true, deletedAt: null, customsToken: 'test-only' };
let company = { ...testCompany } as Omit<typeof testCompany, 'deletedAt' | 'customsToken'> & { deletedAt: Date | null; customsToken: string | null };

beforeEach(() => {
    vi.resetAllMocks();
    mocks.identity.mockResolvedValue({ user: { email: 'synthetic@example.invalid' } });
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', ' , session-company, session-company, ,');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', undefined);
    vi.stubEnv('RENDER_EXTERNAL_URL', undefined);
    company = { ...testCompany };
    mocks.status.mockResolvedValue({ enabled: true, status: 'syncing' });
    mocks.count.mockImplementation(async ({ where }) => company.id === where.id && company.customsToken ? 1 : 0);
    mocks.find.mockImplementation(async ({ where, select }) =>
        company.id === where.id && company.isActive === where.isActive && company.deletedAt === where.deletedAt
        && (!where.OR || where.OR.some((predicate: { id?: { in: string[] }; edrpou?: { in: string[] } }) =>
            predicate.id?.in.includes(company.id) || predicate.edrpou?.in.includes(company.edrpou),
        )) ? (select.customsToken ? { id: company.id, customsToken: company.customsToken } : { id: company.id }) : null,
    );
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

it('leaves legacy behavior unchanged while the feature is off', async () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    const response = await POST(new Request(endpoint, { method: 'POST' }));
    expect(await response.json()).toEqual({ enabled: false });
    expect(mocks.access).not.toHaveBeenCalled();
});

it.each([undefined, '', ' , , '])('fails closed for an absent or empty allowlist (%s)', async (list) => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', list);
    for (const result of [await GET(), await POST(new Request(endpoint, { method: 'POST' }))]) {
        expect(await result.json()).toEqual({ enabled: false });
    }
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
});

it.each(['other-company', 'session-company-extra', 'SESSION-COMPANY'])(
    'keeps legacy behavior for exact nonmatching company %s without reading or writing sync state',
    async (companyId) => {
        mocks.access.mockResolvedValue({ success: true, companyId, role: 'OWNER' });
        const request = new Request(endpoint, { method: 'POST', body: JSON.stringify({ companyId: 'session-company' }) });
        for (const result of [await GET(), await POST(request)]) {
            expect(await result.json()).toEqual({ enabled: false });
        }
        expect(mocks.find).toHaveBeenCalledTimes(2);
        expect(mocks.status).not.toHaveBeenCalled();
        expect(mocks.record).not.toHaveBeenCalled();
    },
);

it('starts a Node worker only with a nonempty enabled allowlist and not during build', async () => {
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    await register();
    expect(mocks.start).not.toHaveBeenCalled();

    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
    await register();
    expect(mocks.start).not.toHaveBeenCalled();

    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', '*, 123, 123456789x');
    await register();
    expect(mocks.start).not.toHaveBeenCalled();

    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', allowedCode);
    await register();
    expect(mocks.start).toHaveBeenCalledTimes(1);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2026-12-06T12:00:00Z');
    await register();
    expect(mocks.start).toHaveBeenCalledTimes(1);
});

it.each([allowedCode, '01234567'])('matches the exact code from the active authenticated company (%s)', async (code) => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', `bad,* , ${code}`);
    company.edrpou = code;
    mocks.access.mockResolvedValue({ success: true, companyId: company.id, role: 'OWNER' });
    expect(await (await GET()).json()).toEqual({ enabled: true, status: 'syncing' });
    expect(mocks.find).toHaveBeenLastCalledWith({
        where: { id: company.id, isActive: true, deletedAt: null, NOT: demoExclusion, OR: [{ edrpou: { in: [code] } }] },
        select: { id: true, customsToken: false },
    });
    expect(await (await POST(new Request(endpoint, { method: 'POST' }))).json()).toEqual({ enabled: true, status: 'syncing' });
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(company.id, 'test-only');
});

it.each(['different code', 'inactive', 'deleted'])('denies pilot scope for an active-session company with %s', async (condition) => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', allowedCode);
    mocks.access.mockResolvedValue({ success: true, companyId: company.id, role: 'OWNER' });
    if (condition === 'different code') company.edrpou = allowedCode.slice(1);
    if (condition === 'inactive') company.isActive = false;
    if (condition === 'deleted') company.deletedAt = new Date();
    const request = new Request(endpoint, { method: 'POST', body: JSON.stringify({ companyCode: allowedCode }) });
    expect(await (await GET()).json()).toEqual({ enabled: false });
    expect(await (await POST(request)).json()).toEqual({ enabled: false });
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.status).not.toHaveBeenCalled();
});

it.each(['', '2026-02-30T18:00:00Z', '2026-12-07T14:00:00+02:00', '2026-12-06T12:00:00Z'])(
    'stops before any company read when expiry is invalid or reached (%s)',
    async (value) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', value);
        expect(await (await GET()).json()).toEqual({ enabled: false });
        expect(await (await POST(new Request(endpoint, { method: 'POST' }))).json()).toEqual({ enabled: false });
        expect(mocks.access).not.toHaveBeenCalled();
        expect(mocks.find).not.toHaveBeenCalled();
        expect(mocks.record).not.toHaveBeenCalled();
    },
);

it('rejects cross-origin and unauthenticated presence without enqueueing', async () => {
    const request = new Request(endpoint, { method: 'POST', headers: { origin: 'https://other.invalid' } });
    expect((await POST(request)).status).toBe(403);
    expect(mocks.access).not.toHaveBeenCalled();
    mocks.access.mockResolvedValue({ success: false });
    expect((await POST(new Request(endpoint, { method: 'POST' }))).status).toBe(401);
    expect(mocks.record).not.toHaveBeenCalled();
});

it('trusts only a configured Render HTTP(S) origin across the internal proxy host', async () => {
    const canonicalOrigin = 'https://pilot.example.invalid';
    const internal = 'http://localhost:4000/api/background-sync';
    const request = (origin: string, site = 'same-origin') => new Request(internal, {
        method: 'POST', headers: { origin, 'sec-fetch-site': site, 'x-forwarded-host': 'untrusted.example.invalid' },
    });
    mocks.access.mockResolvedValue({ success: true, companyId: company.id, role: 'OWNER' });

    vi.stubEnv('RENDER_EXTERNAL_URL', 'not-a-url');
    expect((await POST(request(canonicalOrigin))).status).toBe(403);
    vi.stubEnv('RENDER_EXTERNAL_URL', 'https:pilot.example.invalid');
    expect((await POST(request(canonicalOrigin))).status).toBe(403);
    vi.stubEnv('RENDER_EXTERNAL_URL', 'ftp://pilot.example.invalid');
    expect((await POST(request(canonicalOrigin))).status).toBe(403);
    vi.stubEnv('RENDER_EXTERNAL_URL', canonicalOrigin + '/');
    expect((await POST(request('https://untrusted.example.invalid'))).status).toBe(403);
    expect((await POST(request(canonicalOrigin, 'cross-site'))).status).toBe(403);
    expect(mocks.access).not.toHaveBeenCalled();

    expect((await POST(request(canonicalOrigin))).status).toBe(200);
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(company.id, 'test-only');
});

it('accepts first-party presence on the MRNode custom domain behind Render', async () => {
    vi.stubEnv('RENDER_EXTERNAL_URL', 'https://mrnode.onrender.com');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    mocks.access.mockResolvedValue({ success: true, companyId: company.id, role: 'OWNER' });
    const origin = 'https://mrnode.brokerua.com';
    const request = (value: string, site = 'same-origin') =>
        new Request('http://localhost:10000/api/background-sync', {
            method: 'POST', headers: { origin: value, 'sec-fetch-site': site },
        });

    expect((await POST(request(origin, 'cross-site'))).status).toBe(403);
    expect((await POST(request('https://www.brokerua.com'))).status).toBe(403);
    expect(mocks.record).not.toHaveBeenCalled();
    expect((await POST(request(origin))).status).toBe(200);
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(company.id, 'test-only');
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

it('returns the signed-in company journal without refreshing presence or caching', async () => {
    mocks.access.mockResolvedValue({ success: true, companyId: 'session-company', role: 'VIEWER' });
    const checkedAt = '2026-12-06T12:05:00.000Z';
    const payload = {
        enabled: true, status: 'waiting', failedDetails: 1, lastSuccessfulCheckAt: checkedAt,
        activity: [{ fromDay: '2026-11-30', toDay: '2026-12-06', checkedAt, received: 0, added: 0, updated: 0, skippedDeleted: 0 }],
    };
    mocks.status.mockResolvedValue(payload);
    const response = await GET();
    expect(await response.json()).toEqual(payload);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(mocks.status).toHaveBeenCalledExactlyOnceWith('session-company');
    expect(mocks.record).not.toHaveBeenCalled();
});

it('reads no token on GET and shows blocked while retaining the scoped journal when the token is missing', async () => {
    mocks.access.mockResolvedValue({ success: true, companyId: 'session-company', role: 'OWNER' });
    company.customsToken = null;
    mocks.status.mockResolvedValue({ enabled: true, status: 'idle', activity: [], lastSuccessfulCheckAt: null });
    expect(await (await GET()).json()).toEqual({
        enabled: true, status: 'blocked', activity: [], lastSuccessfulCheckAt: null,
    });
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ select: { id: true, customsToken: false } }));
    expect(mocks.count).toHaveBeenCalledExactlyOnceWith({ where: {
        id: 'session-company', isActive: true, deletedAt: null, NOT: demoExclusion,
        OR: [{ id: { in: ['session-company'] } }],
        AND: [{ customsToken: { not: null } }, { customsToken: { not: '' } }],
    } });
    expect(mocks.record).not.toHaveBeenCalled();
});

it('never sends a tokenless company back to the manual page in token mode', async () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    mocks.access.mockResolvedValue({ success: true, companyId: company.id, role: 'OWNER' });
    company.customsToken = null;
    for (const r of [await GET(), await POST(new Request(endpoint, { method: 'POST' }))]) {
        expect(await r.json()).toEqual({ enabled: true, status: 'blocked' });
    }
    expect(mocks.record).not.toHaveBeenCalled();

    company.customsToken = 'fake-token';
    expect(await (await POST(new Request(endpoint, { method: 'POST' }))).json()).toEqual({ enabled: true, status: 'syncing' });
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(company.id, 'fake-token');
    company.isActive = false;
    expect(await (await GET()).json()).toEqual({ enabled: true, status: 'blocked' });
    expect(mocks.record).toHaveBeenCalledTimes(1);
});


it.each(['OWNER', 'MEMBER'] as const)('does not queue Customs work for the demo identity with role %s', async (role) => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    mocks.identity.mockResolvedValue({ user: { email: 'test@gmail.com' } });
    mocks.access.mockResolvedValue({ success: true, companyId: company.id, role });
    const result = await POST(new Request(endpoint, { method: 'POST' }));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ enabled: true, status: 'idle' });
    expect(mocks.find).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ select: { id: true, customsToken: false } }));
    expect(mocks.status).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
});


it.each(['OWNER', 'MEMBER', 'VIEWER'])('lets a %s read a permitted explicit company without announcing presence', async (role) => {
    company.id = 'other-company';
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', 'session-company,other-company');
    mocks.selectedAccess.mockResolvedValue({ success: true, companyId: 'other-company', role });
    const result = await GET(new Request(endpoint + '?companyId=other-company'));
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(await result.json()).toEqual({ enabled: true, status: 'syncing' });
    expect(mocks.selectedAccess).toHaveBeenNthCalledWith(1, 'other-company');
    expect(mocks.status).toHaveBeenCalledExactlyOnceWith('other-company');
    expect(mocks.find.mock.calls[0][0].select).toEqual({ id: true, customsToken: false });
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
});

it('does not fall back when the explicit company is unavailable or access is revoked mid-read', async () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', 'session-company,other-company');
    company.id = 'other-company';
    const request = new Request(endpoint + '?companyId=other-company');
    mocks.selectedAccess.mockResolvedValueOnce({ success: false });
    expect((await GET(request)).status).toBe(403);
    expect(mocks.status).not.toHaveBeenCalled();
    mocks.selectedAccess.mockResolvedValueOnce({ success: true, companyId: 'other-company', role: 'MEMBER' })
        .mockResolvedValueOnce({ success: false });
    const revoked = await GET(request);
    expect(revoked.status).toBe(403);
    expect(await revoked.json()).toEqual({ enabled: true, status: 'idle' });
    expect(mocks.access).not.toHaveBeenCalled();
});

it.each(['', 'a&companyId=b', '%20'])('rejects invalid explicit company selection %s', async (value) => {
    expect((await GET(new Request(endpoint + '?companyId=' + value))).status).toBe(400);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.selectedAccess).not.toHaveBeenCalled();
});


it.each(['OWNER', 'MEMBER', 'VIEWER'] as const)('keeps explicit POST in one authorized company for %s', async (role) => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    company.id = 'other-company';
    mocks.selectedAccess.mockResolvedValue({ success: true, companyId: company.id, role });
    const result = await POST(new Request(endpoint + '?companyId=other-company', { method: 'POST' }));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ enabled: true, status: 'syncing' });
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.status).toHaveBeenCalledExactlyOnceWith(company.id);
    if (role === 'VIEWER') {
        expect(mocks.record).not.toHaveBeenCalled();
        expect(mocks.find.mock.calls[0][0].select.customsToken).toBe(false);
    } else {
        expect(mocks.record).toHaveBeenCalledExactlyOnceWith(company.id, 'test-only');
    }
});

it('does not announce presence after revocation or demotion while resolving the explicit company', async () => {
    company.id = 'other-company';
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    const request = new Request(endpoint + '?companyId=other-company', { method: 'POST' });
    for (const latest of [{ success: false }, { success: true, companyId: company.id, role: 'VIEWER' }]) {
        mocks.selectedAccess.mockResolvedValueOnce({ success: true, companyId: company.id, role: 'OWNER' }).mockResolvedValueOnce(latest);
        expect((await POST(request)).status).toBe(403);
    }
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
});

it('rejects cross-origin or multiple explicit companies before presence lookups', async () => {
    expect((await POST(new Request(endpoint + '?companyId=a&companyId=b', { method: 'POST' }))).status).toBe(400);
    expect((await POST(new Request(endpoint + '?companyId=a', { method: 'POST', headers: { origin: 'https://other.invalid' } }))).status).toBe(403);
    expect(mocks.selectedAccess).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
});

it('validates the exact selected company before returning reserve mode', async () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    const request = new Request(endpoint + '?companyId=session-company');
    mocks.selectedAccess.mockResolvedValueOnce({ success: false });
    expect((await GET(request)).status).toBe(403);
    expect(mocks.find).not.toHaveBeenCalled();
    mocks.selectedAccess.mockResolvedValue({ success: true, companyId: company.id, role: 'MEMBER' });
    expect(await (await GET(request)).json()).toEqual({ enabled: false });
    expect(mocks.find).toHaveBeenCalledWith({
        where: { id: company.id, isActive: true, deletedAt: null }, select: { id: true },
    });
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
});


function enableOnlineMode(role = 'OWNER') {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', '1');
    mocks.selectedAccess.mockResolvedValue({ success: true, companyId: company.id, role });
    return (signal?: AbortSignal) => new Request(endpoint + '?companyId=' + company.id, {
        method: 'POST', headers: { origin: 'https://example.invalid', 'sec-fetch-site': 'same-origin' }, signal,
    });
}

it('online-only never starts the periodic worker in production runtime', async () => {
    enableOnlineMode();
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    await register();
    expect(mocks.start).not.toHaveBeenCalled();
});

it.each(['OWNER', 'MEMBER'])('online-only awaits one exact-company tick for %s', async role => {
    const request = enableOnlineMode(role);
    let finish!: () => void;
    const running = new Promise<void>(resolve => { finish = resolve; });
    mocks.tick.mockReturnValueOnce(running);
    let completed = false;
    const response = POST(request()).then(result => { completed = true; return result; });
    await vi.waitFor(() => expect(mocks.tick).toHaveBeenCalledTimes(1));
    expect(completed).toBe(false);
    expect(mocks.tick.mock.calls[0][0].companyId).toBe(company.id);
    expect(mocks.record).toHaveBeenCalledExactlyOnceWith(company.id, 'test-only');
    expect(await mocks.tick.mock.calls[0][0].stillAuthorized()).toBe(true);
    expect(mocks.access).not.toHaveBeenCalled();
    finish();
    expect((await response).status).toBe(200);
});

it('online-only GET, viewer, demo, missing origin and unscoped POST do not run Customs', async () => {
    const request = enableOnlineMode('VIEWER');
    expect((await GET(new Request(endpoint + '?companyId=' + company.id))).status).toBe(200);
    const viewer = await POST(request());
    expect(viewer.status).toBe(200);
    expect(await viewer.json()).toMatchObject({onlineDriver:false});
    enableOnlineMode();
    expect((await POST(new Request(endpoint, {method:'POST', headers:{origin:'https://example.invalid'}}))).status).toBe(400);
    expect((await POST(new Request(endpoint + '?companyId=' + company.id, {method:'POST'}))).status).toBe(400);
    mocks.identity.mockResolvedValue({ user:{email:'test@gmail.com'} });
    expect((await POST(request())).status).toBe(200);
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.tick).not.toHaveBeenCalled();
});

it('online-only checks revocation and cancellation again just before transport', async () => {
    const request = enableOnlineMode();
    const controller = new AbortController();
    mocks.tick.mockImplementationOnce(async permit => {
        expect(await permit.stillAuthorized()).toBe(true);
        mocks.selectedAccess.mockResolvedValue({ success:false });
        expect(await permit.stillAuthorized()).toBe(false);
        mocks.selectedAccess.mockResolvedValue({ success:true, companyId:company.id, role:'OWNER' });
        controller.abort();
        expect(await permit.stillAuthorized()).toBe(false);
    });
    await POST(request(controller.signal));
    expect(mocks.tick).toHaveBeenCalledTimes(1);
});

it('online-only does not register presence for an aborted request', async () => {
    const request = enableOnlineMode();
    const controller = new AbortController();
    controller.abort();
    expect((await POST(request(controller.signal))).status).toBe(403);
    expect(mocks.record).not.toHaveBeenCalled();
    expect(mocks.tick).not.toHaveBeenCalled();
});
