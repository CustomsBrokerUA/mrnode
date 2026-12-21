import 'server-only';
import type { CatalogOwner } from './catalog-policy';
import type { EncryptedDatabaseBackup } from './export';
import { withBackupReauthentication } from './protected-command';

type Gate = Parameters<typeof withBackupReauthentication>[1];
type DownloadInput = { activeDatabaseId: string; catalogRevision: number; owner: CatalogOwner };
type Resolution = { status: 'ready'; generate(): Promise<EncryptedDatabaseBackup> } | { status: 'denied' | 'stale' | 'busy' };
const BODY_LIMIT = 4096;
const MAX_FILE_BYTES = 256 * 1024 * 1024;
const responseHeaders = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

function failure(status: 'denied' | 'stale' | 'busy' | 'unavailable', code: number) {
    return Response.json({ status }, { status: code, headers: responseHeaders });
}

async function readSmallJson(req: Request): Promise<unknown> {
    const size = req.headers.get('content-length');
    if (size !== null && (!/^\d+$/.test(size) || Number(size) > BODY_LIMIT)) throw new Error();
    const reader = req.body?.getReader();
    if (!reader) throw new Error();
    const bytes = new Uint8Array(BODY_LIMIT);
    let written = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (written + value.length > BODY_LIMIT) throw new Error();
            bytes.set(value, written);
            written += value.length;
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, written)));
    } catch (error) {
        void reader.cancel().catch(() => {});
        throw error;
    } finally { reader.releaseLock(); }
}

function serve(backup: EncryptedDatabaseBackup) {
    if (!Number.isSafeInteger(backup.contentLength) || backup.contentLength <= 0 || backup.contentLength > MAX_FILE_BYTES) throw new Error();
    const source = backup.openDownload();
    const iterator = source[Symbol.asyncIterator]();
    let cleanup: Promise<void> | undefined;
    function dispose() {
        if (!cleanup) {
            source.destroy();
            cleanup = Promise.resolve().then(() => backup.dispose()).catch(() => {});
        }
        return cleanup;
    }
    const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const item = await iterator.next();
                if (cleanup) return;
                if (item.done) {
                    await dispose();
                    controller.close();
                } else controller.enqueue(new Uint8Array(item.value));
            } catch {
                if (cleanup) return;
                await dispose();
                controller.error(new Error('Backup transfer interrupted'));
            }
        },
        cancel: dispose,
    });
    return new Response(stream, { headers: {
        ...responseHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="backup.mrnode"',
        'Content-Length': String(backup.contentLength),
    } });
}

/** Download-only HTTP boundary for the isolated preview. No route registers this helper by default.
 * Resolve must independently bind the current revision and active ID to a server-owned target.
 */
export function isolatedBackupDownloadHandler(deps: { origin: string; gate: Gate; resolve(input: DownloadInput): Promise<Resolution> }) {
    const trustedOrigin = new URL(deps.origin).origin;
    return async (request: Request): Promise<Response> => {
        if (request.method !== 'POST') return failure('denied', 405);
        if (new URL(request.url).origin !== trustedOrigin || request.headers.get('origin') !== trustedOrigin) return failure('denied', 403);
        if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return failure('denied', 415);
        let input: unknown;
        try { input = await readSmallJson(request); } catch { return failure('denied', 400); }
        try {
            const result = await withBackupReauthentication(input, deps.gate, async (command, owner) => {
                if (command.kind !== 'download') return failure('denied', 403);
                const target = await deps.resolve({ activeDatabaseId: command.activeDatabaseId, catalogRevision: command.catalogRevision, owner });
                if (target.status !== 'ready') return failure(target.status, target.status === 'denied' ? 403 : 409);
                const backup = await target.generate();
                try { return serve(backup); } catch (error) {
                    await backup.dispose().catch(() => {});
                    throw error;
                }
            });
            if (result.status === 'submitted') return result.result;
            if (result.status === 'throttled') return failure('busy', 429);
            if (result.status === 'unavailable') return failure('unavailable', 503);
            return failure('denied', result.status === 'invalid-request' ? 400 : 403);
        } catch {
            return failure('unavailable', 503);
        }
    };
}
