import { PrismaClient } from '@prisma/client';
import { Readable } from 'node:stream';
import { createBackupDownloadController, type DownloadControllerDependencies } from './download-controller';
import { withBackupReauthentication } from './protected-command';
import { expect, it, vi } from 'vitest';
import { PostgresControlRegistry } from './control-registry';
import { authorizeBackupTarget } from './target-binding';
import type { DatabaseCatalog } from './catalog-policy';

vi.mock('server-only', () => ({}));

const fixtureMode = process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE === '1';
const install = '1ff4eff6-e926-46c8-a967-5f6901de50b9';
function client(role: string, port: number, db: string) {
    // Literal local-only destinations; never inherit a deployment URL.
    return new PrismaClient({ datasources: { db: {
        url: 'postgresql://' + role + ':fixture-local-only@127.0.0.1:' + port + '/' + db
            + '?sslmode=disable&connection_limit=1&connect_timeout=2',
    } } });
}
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { resolve, promise };
}
const catalog: DatabaseCatalog = { revision: 4, activeDatabaseId: 'source', entries: [
    { id: 'source', label: 'Synthetic source', revision: 4, state: 'active', managed: true, retentionHold: false },
    { id: 'restored', label: 'Synthetic target', revision: 4, state: 'restored', managed: true, retentionHold: false },
] };
type Identity = { db: string; cluster: string; port: number };
async function observePhysical(client: PrismaClient) {
    const [id] = await client.$queryRaw<Identity[]>`
        SELECT current_database() AS db, system_identifier::text AS cluster, inet_server_port() AS port FROM pg_control_system()
    `;
    return id;
}

it.runIf(fixtureMode)('uses real PostgreSQL sessions to exclude switching from a download lease', async () => {
    const admin = client('qaprovision', 38531, 'qa_control');
    const source = client('qa_identity', 38532, 'qa_physical');
    const other = client('qa_identity', 38533, 'qa_physical');
    const leaseClient = client('qa_download', 38531, 'qa_control');
    const switchClient = client('qa_switch', 38531, 'qa_control');
    const reader = client('qa_reader', 38531, 'qa_control');
    const release = deferred();
    const entered = deferred();
    const registry = new PostgresControlRegistry(switchClient, install);
    const syntheticIdentity = await observePhysical(source);
    const counterfeit = await observePhysical(other);
    expect(syntheticIdentity.db).toBe(counterfeit.db);
    expect(syntheticIdentity.cluster).not.toBe(counterfeit.cluster);
    expect(syntheticIdentity.port).toBe(38532);
    expect(counterfeit.port).toBe(38533);
    const expected = { entryId: 'source', entryRevision: 4, providerResource: 'fixture/source',
        destination: { host: '127.0.0.1', port: 38532, database: 'qa_physical' } };

    // Test-only lease acquires the same registry row lock as the draft switch.
    // This is not a production identity scheme or streaming transaction budget.
    async function withLease(candidate: PrismaClient | null, run: () => Promise<void>) {
        return leaseClient.$transaction(async tx => {
            const [snap] = await tx.$queryRaw<Array<{ revision: number; catalog: DatabaseCatalog; pending: boolean }>>`
                SELECT revision,catalog,operation_id IS NOT NULL AS pending
                FROM mrnode_control.registry WHERE installation_id=${install}::uuid FOR UPDATE
            `;
            if (!snap || snap.pending || snap.revision !== 4 || snap.catalog.activeDatabaseId !== 'source') return false;
            const actual = candidate ? await observePhysical(candidate) : null;
            if (!actual) return false;
            // The local harness models provider metadata using known distinct ports.
            // This deliberately keeps the resource label the same, to exercise the
            // independent endpoint guard even if a stale catalog reuses that label.
            const destination = { host: '127.0.0.1', port: actual.port, database: actual.db };
            const verified = authorizeBackupTarget({
                inventory: { revision: snap.revision, catalog: snap.catalog, operation: null },
                expected, observed: { binding: 'exclusive-direct', providerResource: 'fixture/source', destination },
            }, destination);
            if (!verified) return false;
            await run();
            return true;
        }, { maxWait: 1000, timeout: 10000 });
    }

    try {
        const [rights] = await reader.$queryRaw<Array<{ read: boolean; write: boolean }>>`
            SELECT has_table_privilege(current_user,'mrnode_control.registry','SELECT') AS read,
                has_column_privilege(current_user,'mrnode_control.registry','revision','UPDATE') AS write
        `;
        expect(rights).toEqual({ read: true, write: false });

        const exportWork = vi.fn(async () => {});
        expect(await withLease(other, exportWork)).toBe(false);
        expect(await withLease(null, exportWork)).toBe(false);
        expect(exportWork).not.toHaveBeenCalled();

        const cancelled = new Error('fixture download cancellation');
        await expect(withLease(source, async () => { throw cancelled; })).rejects.toBe(cancelled);
        expect(await withLease(source, exportWork)).toBe(true);

        // Kill only the exact connection holding this disposable fixture lock.
        // No production monitor or PostgreSQL privileges are configured here.
        const lost = new AbortController();
        const releaseLostRun = deferred();
        const signerReady = deferred();
        const sawAbort = vi.fn();
        const dispose = vi.fn(async () => {});
        const openDownload = vi.fn(() => Readable.from([]));
        const proofOwner = { id: 'fixture-owner', email: 'owner@fixture.invalid', sessionVersion: 1 };
        let targetPid: number | undefined;
        const acquire: DownloadControllerDependencies['acquireVerifiedTarget'] = async () => {
            let publish!: (lease: Awaited<ReturnType<DownloadControllerDependencies['acquireVerifiedTarget']>>) => void;
            const ready = new Promise<Awaited<ReturnType<DownloadControllerDependencies['acquireVerifiedTarget']>>>(resolve => { publish = resolve; });
            const finishRegistry = deferred();
            const txResult = leaseClient.$transaction(async tx => {
                const [row] = await tx.$queryRaw<Array<{ pid: number }>>`
                    SELECT pg_backend_pid() AS pid FROM mrnode_control.registry
                    WHERE installation_id=${install}::uuid FOR UPDATE
                `;
                targetPid = row.pid;
                publish({
                    inventory: { revision: 4, catalog, operation: null }, observedDatabaseId: 'source', lost: lost.signal,
                    async generate(signal) {
                        signal.addEventListener('abort', sawAbort, { once: true });
                        signerReady.resolve();
                        await releaseLostRun.promise;
                        try { await tx.$queryRaw`SELECT 1 AS lock_probe`; }
                        catch { lost.abort(); }
                        // Deliberately simulate a late result even as the registry connection dies.
                        return { contentLength: 80, openDownload, dispose };
                    },
                    async release() {
                        finishRegistry.resolve();
                        return await observedTx;
                    },
                });
                await finishRegistry.promise;
            }, { maxWait: 1000, timeout: 8000 });
            const observedTx = txResult.then(() => 'verified' as const, () => {
                lost.abort();
                publish(null);
                return 'lost' as const;
            });
            return ready;
        };
        const handler = createBackupDownloadController({
            enabled: true, trustedOrigin: 'https://fixture.invalid',
            currentOwner: async () => proofOwner,
            reauthenticate: (input, dispatch) => withBackupReauthentication(input, {
                currentOwner: async () => proofOwner, claimAttempt: async () => true,
                credentialFor: async () => ({ passwordHash: 'fixture', sessionVersion: 1 }),
                comparePassword: async () => true,
            }, dispatch),
            acquireVerifiedTarget: acquire,
        });
        const pendingLoss = handler(new Request('https://fixture.invalid/fixture-only', {
            method: 'POST', headers: { Origin: 'https://fixture.invalid', 'Content-Type': 'application/json' },
            body: JSON.stringify({ password: 'fixture', command: { kind: 'download', activeDatabaseId: 'source', catalogRevision: 4 } }),
        }));
        try {
            await signerReady.promise;
            expect(targetPid).toBeDefined();
            const [terminated] = await admin.$queryRaw<Array<{ stopped: boolean }>>`
                SELECT pg_terminate_backend(pid) AS stopped FROM pg_stat_activity
                WHERE pid=${targetPid}::int AND datname='qa_control' AND usename='qa_download'
            `;
            expect(terminated?.stopped).toBe(true);
        } finally { releaseLostRun.resolve(); }
        const denied = await pendingLoss;
        expect(denied.status).toBe(503);
        expect(denied.headers.has('Content-Disposition')).toBe(false);
        expect(sawAbort).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
        expect(openDownload).not.toHaveBeenCalled();

        const download = withLease(source, async () => { entered.resolve(); await release.promise; });
        await entered.promise;
        let switchDone = false;
        const checkedAtMs = Date.now() - 1;
        const switching = registry.startSwitch({
            intent: { fromId: 'source', toId: 'restored', catalogRevision: 4, toRevision: 4, confirmation: 'restored' },
            authorizedOwner: true, reauthenticated: true, deploymentSupported: true, expectedWorkerCount: 1,
            currentRecovery: { databaseId: 'source', databaseRevision: 4, checkedAtMs, downloadable: true, testedRestoration: true },
            targetVerification: { databaseId: 'restored', databaseRevision: 4, checkedAtMs,
                isolated: true, schemaCompatible: true, backgroundSyncDisabled: true },
        }).then(x => { switchDone = true; return x; });
        try {
            await vi.waitFor(async () => {
                const [status] = await admin.$queryRaw<Array<{ waiting: boolean }>>`
                    SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='qa_switch'
                        AND wait_event_type='Lock' AND query LIKE '%FOR UPDATE%') AS waiting
                `;
                expect(status.waiting).toBe(true);
            }, { timeout: 1500, interval: 25 });
            expect(switchDone).toBe(false);
            expect((await new PostgresControlRegistry(reader, install).read())?.operation).toBeNull();
        } finally {
            release.resolve();
            await Promise.allSettled([download, switching]);
        }
        expect(await download).toBe(true);
        expect((await switching).decision).toBe('ready');
        const afterSwitchAdmission = vi.fn(async () => {});
        expect(await withLease(source, afterSwitchAdmission)).toBe(false);
        expect(afterSwitchAdmission).not.toHaveBeenCalled();
    } finally {
        release.resolve();
        await Promise.allSettled([admin, source, other, leaseClient, switchClient, reader].map(c => c.$disconnect()));
    }
}, 15000);
