import 'server-only';
import { Readable } from 'node:stream';
import { z } from 'zod';
import type { CatalogOwner } from './catalog-policy';
import type { EncryptedDatabaseBackup } from './export';
import type { BackupCommand, ProtectedCommandResult } from './protected-command';
import type { RegistryView } from './control-registry';

const MAX_REQUEST_BYTES = 2048;
const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const downloadRequest = z.object({
    password: z.string().min(1).max(72).refine(value => Buffer.byteLength(value, 'utf8') <= 72),
    command: z.object({
        kind: z.literal('download'),
        activeDatabaseId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
        catalogRevision: z.number().int().min(0).max(2147483647),
    }).strict(),
}).strict();
type Input = z.infer<typeof downloadRequest>;
type Intent = Input['command'];

type VerifiedDownloadLease = {
    inventory: RegistryView;
    /** Independently observed identity for the exact connection bound to generate(). */
    observedDatabaseId: string;
    /** Aborted on involuntary lock loss, including watchdog/transaction failure.
     * Must not abort merely because a verified release succeeded. */
    lost: AbortSignal;
    generate(signal: AbortSignal): Promise<EncryptedDatabaseBackup>;
    /** Return verified only if the registry proves the lock lasted until release. */
    release(): Promise<'verified' | 'lost'>;
};

export type DownloadControllerDependencies = {
    /** Explicitly provisioned; no fallback to the request's Host or forwarded headers. */
    trustedOrigin: string;
    enabled: boolean;
    reauthenticate<T>(input: Input, dispatch: (command: BackupCommand, owner: CatalogOwner) => Promise<T>): Promise<ProtectedCommandResult<T>>;
    currentOwner(): Promise<CatalogOwner | null>;
    /** Hold an exclusive operation/download lease until release, and bind generate to the
     * independently observed physical target. Never infer identity from the submitted ID. */
    acquireVerifiedTarget(intent: Intent, owner: CatalogOwner, signal: AbortSignal): Promise<VerifiedDownloadLease | null>;
};

const safeHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const denied = (status: number) => new Response(null, { headers: safeHeaders, status });

async function readInput(request: Request) {
    const type = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    const length = request.headers.get('content-length');
    if (type !== 'application/json' || !request.body) return null;
    if (length !== null && (!/^\d{1,4}$/.test(length) || Number(length) > MAX_REQUEST_BYTES)) return null;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    const reader = request.body.getReader();
    const abort = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true });
    try {
        if (signal.aborted) { abort(); return null; }
        const chunks: Uint8Array[] = [];
        let bytes = 0;
        for (;;) {
            const part = await reader.read();
            if (signal.aborted) return null;
            if (part.done) break;
            bytes += part.value.byteLength;
            if (bytes > MAX_REQUEST_BYTES) { abort(); return null; }
            chunks.push(part.value);
        }
        if (length !== null && Number(length) !== bytes) return null;
        const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
        const parsed = downloadRequest.safeParse(input);
        return parsed.success ? parsed.data : null;
    } catch {
        abort();
        return null;
    } finally {
        signal.removeEventListener('abort', abort);
        reader.releaseLock();
    }
}

function isTrustedOrigin(request: Request, expected: string) {
    try {
        const parsed = new URL(expected);
        const site = request.headers.get('sec-fetch-site');
        return parsed.protocol === 'https:' && parsed.origin === expected &&
            request.headers.get('origin') === expected && (!site || site === 'same-origin');
    } catch { return false; }
}
function sameOwner(first: CatalogOwner, latest: CatalogOwner | null) {
    return latest !== null && first.id === latest.id && first.email === latest.email && first.sessionVersion === latest.sessionVersion;
}

function downloadResponse(archive: EncryptedDatabaseBackup, signal: AbortSignal) {
    if (signal.aborted || !Number.isSafeInteger(archive.contentLength) ||
        archive.contentLength <= 72 || archive.contentLength > MAX_ARCHIVE_BYTES) throw new Error('Backup unavailable');
    const stream = archive.openDownload();
    const body = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    const abort = () => { stream.destroy(); };
    const cleanup = () => {
        signal.removeEventListener('abort', abort);
        void archive.dispose().catch(() => {});
    };
    stream.once('close', cleanup);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); throw new Error('Backup unavailable'); }
    return new Response(body, { status: 200, headers: {
        ...safeHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="mrnode-backup.mrnode"',
        'Content-Length': String(archive.contentLength),
    } });
}

/** Internal controller for preparation only. No route instantiates it until there
 * is a proven server-side target lease and separate release approval. */
export function createBackupDownloadController(deps: DownloadControllerDependencies) {
    return async function handle(request: Request): Promise<Response> {
        if (deps.enabled !== true) return denied(404);
        if (request.method !== 'POST') return denied(405);
        if (!isTrustedOrigin(request, deps.trustedOrigin)) return denied(403);
        const input = await readInput(request);
        if (!input) return denied(400);

        const prepared: { archive?: EncryptedDatabaseBackup; signal?: AbortSignal } = {};
        let streaming = false;
        try {
            const outcome = await deps.reauthenticate(input, async (command, owner) => {
                if (command.kind !== 'download' || request.signal.aborted) return 409;
                const lease = await deps.acquireVerifiedTarget(command, owner, request.signal);
                if (!lease) return 503;
                const signal = AbortSignal.any([request.signal, lease.lost]);
                prepared.signal = signal;
                try {
                    if (signal.aborted) return 503;
                    const { inventory, observedDatabaseId } = lease;
                    if (inventory.operation !== null ||
                        inventory.revision !== command.catalogRevision ||
                        inventory.catalog.revision !== command.catalogRevision ||
                        inventory.catalog.activeDatabaseId !== command.activeDatabaseId ||
                        observedDatabaseId !== command.activeDatabaseId ||
                        !inventory.catalog.entries.some(entry => entry.id === observedDatabaseId &&
                            entry.state === 'active' && entry.managed)) return 409;
                    if (!sameOwner(owner, await deps.currentOwner())) return 403;
                    if (signal.aborted) return 503;
                    prepared.archive = await lease.generate(signal);
                    if (signal.aborted) return 503;
                    const stillOwner = sameOwner(owner, await deps.currentOwner());
                    return signal.aborted ? 503 : stillOwner ? 200 : 403;
                } finally {
                    if (await lease.release() !== 'verified') throw new Error('Unverified download lease');
                }
            });
            if (outcome.status !== 'submitted') return denied(
                outcome.status === 'throttled' ? 429 :
                    outcome.status === 'invalid-request' ? 400 :
                    outcome.status === 'unavailable' ? 503 : 403,
            );
            if (outcome.result !== 200) return denied(outcome.result);
            if (!prepared.archive || !prepared.signal || prepared.signal.aborted) return denied(503);
            const response = downloadResponse(prepared.archive, prepared.signal);
            streaming = true;
            return response;
        } catch {
            // Do not return database URLs, underlying errors, or administrator details.
            return denied(503);
        } finally {
            if (!streaming && prepared.archive) await prepared.archive.dispose().catch(() => {});
        }
    };
}
