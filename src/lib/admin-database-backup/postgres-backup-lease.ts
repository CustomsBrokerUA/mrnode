import 'server-only';
import type { PrismaClient, Prisma } from '@prisma/client';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { lockBackupRegistryView, type RegistryView } from './control-registry';
import type { DownloadControllerDependencies } from './download-controller';
import type { DatabaseBackupConfig, EncryptedDatabaseBackup } from './export';
import { prepareBoundBackup, type ObservedBackupTarget, type ProvisionedBackupTarget } from './target-binding';

type Acquire = DownloadControllerDependencies['acquireVerifiedTarget'];
type BoundBackup = { observedDatabaseId: string; generate(signal: AbortSignal): Promise<EncryptedDatabaseBackup> };
type Binding = { expected: ProvisionedBackupTarget; observed: ObservedBackupTarget; config: DatabaseBackupConfig };
type Control = Pick<PrismaClient, '$transaction'>;
const LOCK_BUDGET_MS = 130_000;
const TRANSACTION_BUDGET_MS = 140_000;
const HEARTBEAT_MS = 1000;

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}
function unavailable() { return new Error('Backup lease unavailable'); }
async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
        void work.catch(() => {});
        throw unavailable();
    }
    let abort!: () => void;
    const stopped = new Promise<never>((_, reject) => { abort = () => reject(unavailable()); });
    signal.addEventListener('abort', abort, { once: true });
    try { return await Promise.race([work, stopped]); }
    finally { signal.removeEventListener('abort', abort); }
}
async function sessionPid(tx: Prisma.TransactionClient) {
    const [row] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
    if (!row || !Number.isInteger(row.pid)) throw unavailable();
    return row.pid;
}

/** Internal lease primitive; tests may supply inert generation only. The trusted
 * bound callback is not a substitute for the provider proof. Do not use this
 * primitive directly from HTTP or configure the control client from a request. */
export function createBoundPostgresLeaseAcquirer(input: {
    control: Control; installationId: string;
    bindTarget(inventory: RegistryView, signal: AbortSignal): Promise<BoundBackup | null>;
}): Acquire {
    const id = z.uuid().parse(input.installationId);
    return async (intent, _owner, requestSignal) => {
        if (requestSignal.aborted) return null;
        const ready = deferred<Awaited<ReturnType<Acquire>>>();
        const finish = deferred<void>();
        const lost = new AbortController();
        const stopMonitor = new AbortController();
        const budget = AbortSignal.timeout(LOCK_BUDGET_MS);
        const cancellation = AbortSignal.any([requestSignal, budget]);
        function fail() {
            lost.abort();
            finish.resolve();
            ready.resolve(null);
        }
        cancellation.addEventListener('abort', fail, { once: true });
        // If a Prisma query or transaction never completes, the outer budget
        // still prevents any file being issued or further generator work.
        const transaction = input.control.$transaction(async tx => {
            if (cancellation.aborted) throw unavailable();
            // Local to this transaction; idle timeout also fences a paused process.
            await tx.$queryRaw`SELECT set_config('statement_timeout','5000',true),
                set_config('idle_in_transaction_session_timeout','12000',true)`;
            const inventory = await lockBackupRegistryView(tx, id);
            if (!inventory || inventory.operation !== null ||
                inventory.revision !== intent.catalogRevision || inventory.catalog.revision !== intent.catalogRevision ||
                inventory.catalog.activeDatabaseId !== intent.activeDatabaseId ||
                !inventory.catalog.entries.some(e => e.id === intent.activeDatabaseId && e.state === 'active' && e.managed)) {
                throw unavailable();
            }
            const pid = await sessionPid(tx);
            const monitor = (async () => {
                while (!stopMonitor.signal.aborted && !lost.signal.aborted) {
                    try { await delay(HEARTBEAT_MS, undefined, { signal: stopMonitor.signal }); }
                    catch { return; }
                    try { if (await sessionPid(tx) !== pid) throw unavailable(); }
                    catch { fail(); return; }
                }
            })();
            let generated = false, generationFinished = false, releasing = false;
            try {
                const bound = await untilAborted(Promise.resolve().then(() => input.bindTarget(inventory, lost.signal)), lost.signal);
                if (!bound || bound.observedDatabaseId !== intent.activeDatabaseId || lost.signal.aborted) throw unavailable();
                ready.resolve({
                    inventory, observedDatabaseId: bound.observedDatabaseId, lost: lost.signal,
                    async generate(signal) {
                        if (generated || releasing || lost.signal.aborted || stopMonitor.signal.aborted || signal.aborted) throw unavailable();
                        generated = true;
                        try { return await bound.generate(AbortSignal.any([signal, lost.signal])); }
                        finally { generationFinished = true; }
                    },
                    async release() {
                        releasing = true;
                        // A mistaken early release is not verified, even if COMMIT
                        // itself could succeed. Abort the still-running exporter.
                        if (generated && !generationFinished) fail();
                        finish.resolve();
                        // No attachment unless the driver confirms COMMIT.
                        // A lost/aborted transaction always returns lost.
                        return await untilAborted(outcome, lost.signal).catch(() => 'lost' as const);
                    },
                });
                await finish.promise;
                stopMonitor.abort();
                await monitor;
                if (lost.signal.aborted || await sessionPid(tx) !== pid) throw unavailable();
            } finally {
                stopMonitor.abort();
                await monitor;
            }
        }, { maxWait: 1000, timeout: TRANSACTION_BUDGET_MS });
        const outcome = transaction.then(() => lost.signal.aborted ? 'lost' as const : 'verified' as const,
            () => { fail(); return 'lost' as const; }).finally(() => {
            cancellation.removeEventListener('abort', fail);
            ready.resolve(null);
        });
        return ready.promise;
    };
}

/** Server-only composition for the real exporter. The independently provisioned
 * and observed provider data and URL must originate outside the request. An
 * unavailable provider proof or mismatched endpoint cannot call the exporter. */
export function createPostgresBackupLeaseAcquirer(input: {
    control: Control; installationId: string;
    resolveTrustedBinding(inventory: RegistryView, signal: AbortSignal): Promise<Binding | null>;
}): Acquire {
    return createBoundPostgresLeaseAcquirer({
        control: input.control, installationId: input.installationId,
        async bindTarget(inventory, signal) {
            const proof = await input.resolveTrustedBinding(inventory, signal);
            if (!proof || signal.aborted) return null;
            return prepareBoundBackup({ inventory, expected: proof.expected, observed: proof.observed }, proof.config);
        },
    });
}
