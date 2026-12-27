import { Readable } from 'node:stream';
import { randomBytes } from 'node:crypto';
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
const FORM_TYPE = 'application/x-www-form-urlencoded';
function mediaType(request: Request) {
    return request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
}
export function isNativeBackupForm(request: Request) {
    return mediaType(request) === FORM_TYPE;
}
function validPassword(password: unknown): password is string {
    return typeof password === 'string' && password.length > 0 && Buffer.byteLength(password, 'utf8') <= 72;
}
function newAttachmentName() {
    const time = new Date().toISOString().replace(/[:.]/g, '-');
    return `mrnode-backup-${time}-${randomBytes(8).toString('hex')}.mrnode`;
}
const LIMIT = 1024;
const MAX_ARCHIVE = 256 * 1024 * 1024;
function sameOwner(a: Owner, b: Owner | null) {
    return b !== null && a.id === b.id && a.email === b.email && a.sessionVersion === b.sessionVersion;
}
async function passwordFrom(request: Request) {
    const length = request.headers.get('content-length');
    const form = isNativeBackupForm(request);
    if (!request.body || (!form && mediaType(request) !== 'application/json')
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
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        if (form) {
            // Reject malformed percent escapes and invalid encoded UTF-8 instead of accepting replacement characters.
            const parts = raw.split('&');
            if (parts.length !== 1 || !parts[0].startsWith('password=')) return null;
            const password = decodeURIComponent(parts[0].slice('password='.length).replace(/\+/g, ' '));
            return validPassword(password) ? password : null;
        }
        const parsed: unknown = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length !== 1 ||
            !Object.prototype.hasOwnProperty.call(parsed, 'password')) return null;
        const password = (parsed as { password: unknown }).password;
        return validPassword(password) ? password : null;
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
            const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
            const abort = () => { stream.destroy(new DOMException('Download aborted', 'AbortError')); };
            request.signal.addEventListener('abort', abort, { once: true });
            stream.once('close', () => request.signal.removeEventListener('abort', abort));
            if (request.signal.aborted) { abort(); return deny(499); }
            const response = new Response(webStream, { headers: {
                ...headers, 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${isNativeBackupForm(request) ? newAttachmentName() : 'mrnode-backup.mrnode'}"`,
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
