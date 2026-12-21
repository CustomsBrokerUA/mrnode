import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createBackupDownloadController, type DownloadControllerDependencies } from './download-controller';
import { withBackupReauthentication } from './protected-command';
import type { RegistryView } from './control-registry';

vi.mock('server-only', () => ({}));

const origin = 'https://fixture.invalid';
const owner = { id: 'fixture-owner', email: 'owner@fixture.invalid', sessionVersion: 7 };
const payload = { password: 'fixture only', command: { kind: 'download', activeDatabaseId: 'original', catalogRevision: 4 } };
const bytes = Buffer.concat([Buffer.from('MRNODE01'), Buffer.alloc(70, 9)]);
const view = (): RegistryView => ({ revision: 4, operation: null, catalog: {
    revision: 4, activeDatabaseId: 'original',
    entries: [{ id: 'original', label: 'Fixture', revision: 4, state: 'active', managed: true, retentionHold: false }],
} });

function request(options: { body?: unknown; origin?: string; type?: string; method?: string;
    signal?: AbortSignal; length?: string; site?: string; noOrigin?: boolean; } = {}) {
    const headers = new Headers({ 'Content-Type': options.type ?? 'application/json' });
    if (!options.noOrigin) headers.set('Origin', options.origin ?? origin);
    if (options.length) headers.set('Content-Length', options.length);
    if (options.site) headers.set('Sec-Fetch-Site', options.site);
    const method = options.method ?? 'POST';
    return new Request(origin + '/fixture-only', { method, headers, signal: options.signal,
        body: method === 'POST' ? JSON.stringify(options.body ?? payload) : undefined });
}

function setup() {
    const open = vi.fn((): Readable => Readable.from([bytes]));
    const dispose = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    const snapshot = view();
    const generate = vi.fn(async (_signal: AbortSignal) => ({ contentLength: bytes.length, openDownload: open, dispose }));
    const lease = { inventory: snapshot, observedDatabaseId: 'original', generate, release };
    const acquire = vi.fn<DownloadControllerDependencies['acquireVerifiedTarget']>().mockResolvedValue(lease);
    const currentOwner = vi.fn<DownloadControllerDependencies['currentOwner']>().mockResolvedValue(owner);
    const budget = vi.fn(async () => true);
    const credentialFor = vi.fn(async () => ({ sessionVersion: 7, passwordHash: 'fixture-hash' }));
    const comparePassword = vi.fn(async (value: string, hash: string) => value === payload.password && hash === 'fixture-hash');
    const deps: DownloadControllerDependencies = {
        enabled: true,
        trustedOrigin: origin,
        reauthenticate(input, dispatch) {
            return withBackupReauthentication(input, { currentOwner, claimAttempt: budget, credentialFor, comparePassword }, dispatch);
        },
        currentOwner,
        acquireVerifiedTarget: acquire,
    };
    return { open, dispose, release, snapshot, lease, generate, acquire, currentOwner, budget, credentialFor, comparePassword, deps,
        handle: createBackupDownloadController(deps) };
}

describe('server-only database backup download controller', () => {
    it.each([
        ['disabled', 404, {}],
        ['GET', 405, { method: 'GET' }],
        ['no Origin', 403, { noOrigin: true }],
        ['wrong Origin', 403, { origin: 'https://different.fixture.invalid' }],
        ['cross-site fetch', 403, { site: 'cross-site' }],
        ['content type', 400, { type: 'text/plain' }],
        ['long declared request', 400, { length: '3000' }],
        ['incorrect declared length', 400, { length: '20' }],
        ['long body without length header', 400, { body: { x: 'a'.repeat(2200) } }],
        ['unknown DB URL field', 400, { body: { ...payload, databaseUrl: 'fixture-rejected' } }],
        ['non-download operation', 400, { body: { ...payload, command: { ...payload.command, kind: 'delete' } } }],
        ['non-ASCII password above byte limit', 400, { body: { ...payload, password: 'я'.repeat(37) } }],
    ] as const)('denies %s without auth, lease or export', async (name, status, opts) => {
        const x = setup();
        const handler = name === 'disabled' ? createBackupDownloadController({ ...x.deps, enabled: false }) : x.handle;
        const r = await handler(request(opts));
        expect(r.status).toBe(status);
        expect(r.headers.get('Cache-Control')).toBe('no-store');
        expect(x.currentOwner).not.toHaveBeenCalled();
        expect(x.acquire).not.toHaveBeenCalled();
        expect(x.generate).not.toHaveBeenCalled();
    });
    it('denies without an owner or after the retry limit', async () => {
        const noOwner = setup();
        noOwner.currentOwner.mockResolvedValue(null);
        expect((await noOwner.handle(request())).status).toBe(503);
        expect(noOwner.acquire).not.toHaveBeenCalled();
        const throttled = setup();
        throttled.budget.mockResolvedValue(false);
        expect((await throttled.handle(request())).status).toBe(429);
        expect(throttled.comparePassword).not.toHaveBeenCalled();
        expect(throttled.acquire).not.toHaveBeenCalled();
    });
    it('denies wrong password and session revoked during reauthentication', async () => {
        const wrong = setup();
        expect((await wrong.handle(request({ body: { ...payload, password: 'wrong' } }))).status).toBe(403);
        expect(wrong.acquire).not.toHaveBeenCalled();
        const revoked = setup();
        revoked.currentOwner.mockResolvedValueOnce(owner).mockResolvedValueOnce(null);
        expect((await revoked.handle(request())).status).toBe(403);
        expect(revoked.acquire).not.toHaveBeenCalled();
    });
    it.each(['missing lease', 'wrong live identity', 'stale revision', 'active switch', 'unmanaged target'])(
        'never exports with %s', async risk => {
            const x = setup();
            if (risk === 'missing lease') x.acquire.mockResolvedValue(null);
            if (risk === 'wrong live identity') x.lease.observedDatabaseId = 'different';
            if (risk === 'stale revision') x.snapshot.revision = 5;
            if (risk === 'active switch') x.snapshot.operation = { id: 'fixture-operation', state: {
                phase: 'freeze', originalId: 'original', targetId: 'target', revision: 4, activeId: 'original', expectedWorkerCount: 1,
            } };
            if (risk === 'unmanaged target') x.snapshot.catalog.entries[0].managed = false;
            expect((await x.handle(request())).status).toBe(risk === 'missing lease' ? 503 : 409);
            expect(x.generate).not.toHaveBeenCalled();
            expect(x.release).toHaveBeenCalledTimes(risk === 'missing lease' ? 0 : 1);
        },
    );
    it('returns a fixed-name opaque no-store file only after releasing the verified lease', async () => {
        const x = setup();
        const r = await x.handle(request());
        expect(r.status).toBe(200);
        expect(r.headers.get('Content-Type')).toBe('application/octet-stream');
        expect(r.headers.get('Content-Disposition')).toBe('attachment; filename="mrnode-backup.mrnode"');
        expect(r.headers.get('Cache-Control')).toBe('no-store');
        expect(x.release).toHaveBeenCalledOnce();
        expect(Buffer.from(await r.arrayBuffer())).toEqual(bytes);
        await vi.waitFor(() => expect(x.dispose).toHaveBeenCalledOnce());
    });
    it('does not start export if the owner was revoked while obtaining the lease', async () => {
        const x = setup();
        x.currentOwner.mockResolvedValueOnce(owner).mockResolvedValueOnce(owner).mockResolvedValueOnce(null);
        expect((await x.handle(request())).status).toBe(403);
        expect(x.generate).not.toHaveBeenCalled();
        expect(x.release).toHaveBeenCalledOnce();
    });
    it('disposes the unopened archive after revocation or a release failure', async () => {
        const revoked = setup();
        revoked.currentOwner.mockResolvedValueOnce(owner).mockResolvedValueOnce(owner).mockResolvedValueOnce(owner).mockResolvedValueOnce(null);
        expect((await revoked.handle(request())).status).toBe(403);
        expect(revoked.dispose).toHaveBeenCalledOnce();
        expect(revoked.open).not.toHaveBeenCalled();
        const releaseFailed = setup();
        releaseFailed.release.mockRejectedValue(new Error('fixture-only internal error'));
        const r = await releaseFailed.handle(request());
        expect(r.status).toBe(503);
        expect(await r.text()).toBe('');
        expect(releaseFailed.dispose).toHaveBeenCalledOnce();
        expect(releaseFailed.open).not.toHaveBeenCalled();
    });
    it('cleans up when the caller disconnects while downloading', async () => {
        const x = setup();
        const stream = new Readable({ read() {} });
        x.open.mockReturnValue(stream);
        const abort = new AbortController();
        const req = request({ signal: abort.signal });
        const r = await x.handle(req);
        expect(r.status).toBe(200);
        expect(x.generate).toHaveBeenCalledWith(req.signal);
        abort.abort();
        await vi.waitFor(() => expect(stream.destroyed).toBe(true));
        await vi.waitFor(() => expect(x.dispose).toHaveBeenCalledOnce());
    });
});
