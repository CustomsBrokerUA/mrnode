import { Readable } from 'node:stream';
import { z } from 'zod';
import type { EncryptedDatabaseBackup } from './export';

type Owner = { id: string; email: string; sessionVersion: number };
type Lease = { admitted: true; release(): Promise<void> } | { admitted: false; status: 409 | 429 };
type Dependencies = {
    enabled: boolean;
    origin: string;
    owner(): Promise<Owner | null>;
    claim(owner: Owner): Promise<Lease>;
    checkPassword(owner: Owner, password: string): Promise<boolean>;
    generate(signal: AbortSignal): Promise<EncryptedDatabaseBackup>;
};
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const deny = (status: number) => new Response(null, { status, headers });
const inputSchema = z.object({ password: z.string().min(1).max(72).refine(v => Buffer.byteLength(v, 'utf8') <= 72) }).strict();
const LIMIT = 1024;
const MAX_ARCHIVE = 256 * 1024 * 1024;
function sameOwner(a: Owner, b: Owner | null) {
    return b !== null && a.id === b.id && a.email === b.email && a.sessionVersion === b.sessionVersion;
}
async function passwordFrom(request: Request) {
    const length = request.headers.get('content-length');
    if (!request.body || request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
        || length && (!/^\d{1,4}$/.test(length) || Number(length) > LIMIT)) return null;
    const reader = request.body.getReader();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
        if (signal.aborted) { stop(); return null; }
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for (;;) {
            const chunk = await reader.read();
            if (signal.aborted) return null;
            if (chunk.done) break;
            bytes += chunk.value.byteLength;
            if (bytes > LIMIT) { stop(); return null; }
            chunks.push(chunk.value);
        }
        if (length !== null && bytes !== Number(length)) return null;
        const parsed = inputSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))));
        return parsed.success ? parsed.data.password : null;
    } catch { stop(); return null; }
    finally { signal.removeEventListener('abort', stop); reader.releaseLock(); }
}
export function createSimpleBackupController(deps: Dependencies) {
    return async (request: Request): Promise<Response> => {
        if (!deps.enabled) return deny(404);
        if (request.method !== 'POST') return deny(405);
        try {
            const origin = new URL(deps.origin);
            if (origin.protocol !== 'https:' || origin.origin !== deps.origin || request.headers.get('origin') !== deps.origin ||
                (request.headers.has('sec-fetch-site') && request.headers.get('sec-fetch-site') !== 'same-origin')) return deny(403);
        } catch { return deny(503); }
        let archive: EncryptedDatabaseBackup | undefined;
        let lease: Lease | undefined;
        let transferred = false;
        try {
            const owner = await deps.owner();
            if (!owner) return deny(403);
            const password = await passwordFrom(request);
            if (!password) return deny(400);
            lease = await deps.claim(owner);
            if (!lease.admitted) return deny(lease.status);
            if (!await deps.checkPassword(owner, password) || !sameOwner(owner, await deps.owner())) return deny(403);
            if (request.signal.aborted) return deny(499);
            archive = await deps.generate(request.signal);
            if (!sameOwner(owner, await deps.owner()) || request.signal.aborted) return deny(403);
            if (!Number.isSafeInteger(archive.contentLength) || archive.contentLength <= 72 || archive.contentLength > MAX_ARCHIVE) return deny(503);
            const stream = archive.openDownload();
            const abort = () => { stream.destroy(); };
            request.signal.addEventListener('abort', abort, { once: true });
            stream.once('close', () => request.signal.removeEventListener('abort', abort));
            if (request.signal.aborted) { abort(); return deny(499); }
            const response = new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { headers: {
                ...headers, 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="mrnode-backup.mrnode"',
                'Content-Length': String(archive.contentLength),
            } });
            transferred = true;
            return response;
        } catch { return deny(503); }
        finally {
            if (lease?.admitted) await lease.release().catch(() => {});
            if (!transferred && archive) await archive.dispose().catch(() => {});
        }
    };
}
