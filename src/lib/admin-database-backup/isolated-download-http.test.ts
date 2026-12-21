import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { isolatedBackupDownloadHandler } from './isolated-download-http';

const origin = 'https://private-backup.example.invalid';
const owner = { id: 'fixture', email: 'owner@example.invalid', sessionVersion: 1 };
const req = { command: { kind: 'download', activeDatabaseId: 'original', catalogRevision: 3 }, password: 'fixture-only' };
function makeRequest(input: unknown = req, from = origin, urlOrigin = origin) {
    return new Request(urlOrigin + '/private-download', {
        method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
}

function fixture() {
    const file = Buffer.from('synthetic file, not a database dump');
    const dispose = vi.fn(async () => {});
    const gate = {
        currentOwner: vi.fn(async (): Promise<typeof owner | null> => owner),
        claimAttempt: vi.fn(async () => true),
        credentialFor: vi.fn(async () => ({ sessionVersion: 1, passwordHash: 'not-a-real-hash' })),
        comparePassword: vi.fn(async (candidate: string) => candidate === req.password),
    };
    const openDownload = vi.fn(() => Readable.from([file]));
    const generate = vi.fn(async () => ({ contentLength: file.length, openDownload, dispose }));
    const resolve = vi.fn(async (): Promise<{ status: 'ready'; generate: typeof generate } | { status: 'stale' }> => ({ status: 'ready', generate }));
    return { handler: isolatedBackupDownloadHandler({ origin, gate, resolve }), gate, resolve, dispose, generate, openDownload, file };
}

describe('isolated backup download HTTP boundary', () => {
    it('streams a verified owner download without cache and releases it on completion', async () => {
        const f = fixture(), res = await f.handler(makeRequest());
        expect(res.status).toBe(200);
        expect(res.headers.get('content-disposition')).toBe('attachment; filename="backup.mrnode"');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(Number(res.headers.get('content-length'))).toBe(f.file.length);
        expect(Buffer.from(await res.arrayBuffer())).toEqual(f.file);
        expect(f.resolve).toHaveBeenCalledWith({ activeDatabaseId: 'original', catalogRevision: 3, owner });
        expect(f.dispose).toHaveBeenCalledTimes(1);
    });

    it('cleans up on a canceled transfer', async () => {
        const f = fixture();
        f.openDownload.mockImplementationOnce(() => Readable.from((async function* () {
            yield f.file.subarray(0, 1);
            yield f.file.subarray(1);
        })()));
        const res = await f.handler(makeRequest());
        const reader = res.body!.getReader();
        expect((await reader.read()).done).toBe(false);
        await reader.cancel();
        expect(f.dispose).toHaveBeenCalledTimes(1);
    });

    it('rejects insecure origins, methods, non-JSON and oversized requests before auth', async () => {
        const f = fixture();
        expect((await f.handler(makeRequest(req, 'https://other.example.invalid'))).status).toBe(403);
        expect((await f.handler(makeRequest(req, origin, 'https://other.example.invalid'))).status).toBe(403);
        expect((await f.handler(new Request(origin))).status).toBe(405);
        expect((await f.handler(new Request(origin, { headers: { origin }, method: 'POST', body: 'data' }))).status).toBe(415);
        expect((await f.handler(makeRequest('a'.repeat(4096)))).status).toBe(400);
        expect(f.gate.currentOwner).not.toHaveBeenCalled();
    });

    it('does not resolve or generate after wrong password or revoked owner', async () => {
        const f = fixture();
        expect((await f.handler(makeRequest({ ...req, password: 'wrong' }))).status).toBe(403);
        f.gate.currentOwner.mockResolvedValueOnce(owner).mockResolvedValueOnce(null);
        expect((await f.handler(makeRequest())).status).toBe(403);
        expect(f.resolve).not.toHaveBeenCalled();
        expect(f.generate).not.toHaveBeenCalled();
    });

    it('rejects a different action and refuses stale inventory before generating', async () => {
        const f = fixture();
        const del = { password: req.password, command: { kind: 'delete', catalogRevision: 3, databaseRevision: 1, databaseId: 'spare', confirmation: 'spare' } };
        expect((await f.handler(makeRequest(del))).status).toBe(403);
        expect(f.resolve).not.toHaveBeenCalled();
        f.resolve.mockResolvedValueOnce({ status: 'stale' });
        expect((await f.handler(makeRequest())).status).toBe(409);
        expect(f.generate).not.toHaveBeenCalled();
    });

    it('releases the file when opening the download throws and hides backend details', async () => {
        const f = fixture();
        f.openDownload.mockImplementationOnce(() => { throw new Error('private internal details'); });
        const res = await f.handler(makeRequest());
        expect(res.status).toBe(503);
        expect(await res.json()).toEqual({ status: 'unavailable' });
        expect(f.dispose).toHaveBeenCalledTimes(1);
    });
});
