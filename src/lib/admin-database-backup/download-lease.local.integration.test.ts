import { PrismaClient } from '@prisma/client';
import { Readable } from 'node:stream';
import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DatabaseBackupScreen } from '@/app/dashboard/admin/backups/screen';
import type { BackupPanelAdapter } from '@/app/dashboard/admin/backups/action-panel';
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

it.runIf(fixtureMode)('uses the backup button and owner controller with real PostgreSQL exclusion and lock loss', async () => {
    const admin = client('qaprovision', 38531, 'qa_control');
    const source = client('qa_identity', 38532, 'qa_physical');
    const other = client('qa_identity', 38533, 'qa_physical');
    const leaseClient = client('qa_download', 38531, 'qa_control');
    const switchClient = client('qa_switch', 38531, 'qa_control');
    const reader = client('qa_reader', 38531, 'qa_control');
    const release = deferred();
    const entered = deferred();
    const releaseLostRun = deferred();
    const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:synthetic-lease');
    URL.revokeObjectURL = vi.fn();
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
        let losingLock = true;
        const signerReady = deferred();
        const sawAbort = vi.fn();
        const dispose = vi.fn(async () => {});
        const openDownload = vi.fn(() => Readable.from([Buffer.alloc(80, 1)]));
        const proofOwner = { id: 'fixture-owner', email: 'owner@fixture.invalid', sessionVersion: 1 };
        let targetPid: number | undefined;
        const acquire: DownloadControllerDependencies['acquireVerifiedTarget'] = async () => {
            const lost = new AbortController();
            const lose = losingLock;
            let publish!: (lease: Awaited<ReturnType<DownloadControllerDependencies['acquireVerifiedTarget']>>) => void;
            const ready = new Promise<Awaited<ReturnType<DownloadControllerDependencies['acquireVerifiedTarget']>>>(resolve => { publish = resolve; });
            const finishRegistry = deferred();
            const txResult = leaseClient.$transaction(async tx => {
                const [row] = await tx.$queryRaw<Array<{ pid: number; revision: number; catalog: DatabaseCatalog; pending: boolean }>>`
                    SELECT pg_backend_pid() AS pid,revision,catalog,operation_id IS NOT NULL AS pending FROM mrnode_control.registry
                    WHERE installation_id=${install}::uuid FOR UPDATE
                `;
                if (!row || row.pending || row.revision !== 4 || row.catalog.activeDatabaseId !== 'source') { publish(null); return; }
                const actual = await observePhysical(source);
                const destination = { host: '127.0.0.1', port: actual.port, database: actual.db };
                const inventory = { revision: row.revision, catalog: row.catalog, operation: null };
                if (!authorizeBackupTarget({
                    inventory, expected, observed: { binding: 'exclusive-direct', providerResource: 'fixture/source', destination },
                }, destination)) { publish(null); return; }
                targetPid = row.pid;
                publish({
                    inventory, observedDatabaseId: 'source', lost: lost.signal,
                    async generate(signal) {
                        signal.addEventListener('abort', sawAbort, { once: true });
                        (lose ? signerReady : entered).resolve();
                        await (lose ? releaseLostRun : release).promise;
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
                comparePassword: async (value) => value === 'fixture',
            }, dispatch),
            acquireVerifiedTarget: acquire,
        });
        const outcomes: Array<{ status: number; attachment: boolean }> = [];
        const adapter: BackupPanelAdapter = {
            async stage() { return { status: 'denied' }; },
            async submit(input) {
                if (input.command.kind !== 'download') return { status: 'denied' };
                const response = await handler(new Request('https://fixture.invalid/fixture-only', {
                    method: 'POST', headers: { Origin: 'https://fixture.invalid', 'Content-Type': 'application/json' },
                    body: JSON.stringify(input),
                }));
                outcomes.push({ status: response.status, attachment: response.headers.has('Content-Disposition') });
                if (response.status !== 200) return { status: 'denied' };
                const bytes = new Uint8Array(await response.arrayBuffer());
                expect(bytes).toEqual(Uint8Array.from(Buffer.alloc(80, 1)));
                return { status: 'accepted', download: new Blob([bytes]) };
            },
        };
        render(createElement(DatabaseBackupScreen, { inventory: { revision: 4, catalog, operation: null }, fixtureAdapter: adapter }));
        const confirm = () => {
            fireEvent.change(screen.getByLabelText('Пароль MRNode'), { target: { value: 'fixture' } });
            fireEvent.submit(screen.getByRole('form', { name: 'Підтвердження дії з базою' }));
        };
        fireEvent.click(screen.getByRole('button', { name: 'Зберегти зашифровану копію' }));
        confirm();
        try {
            await signerReady.promise;
            expect(targetPid).toBeDefined();
            const [terminated] = await admin.$queryRaw<Array<{ stopped: boolean }>>`
                SELECT pg_terminate_backend(pid) AS stopped FROM pg_stat_activity
                WHERE pid=${targetPid}::int AND datname='qa_control' AND usename='qa_download'
            `;
            expect(terminated?.stopped).toBe(true);
        } finally {
            await act(async () => {
                releaseLostRun.resolve();
                await vi.waitFor(() => expect(outcomes).toHaveLength(1));
            });
        }
        await screen.findByText('Дію не підтверджено. Перевір стан підключення перед повтором.');
        expect(outcomes).toEqual([{ status: 503, attachment: false }]);
        expect(anchor).not.toHaveBeenCalled();
        expect(sawAbort).toHaveBeenCalledOnce();
        expect(dispose).toHaveBeenCalledOnce();
        expect(openDownload).not.toHaveBeenCalled();

        // Retry via the same form, with real lock held until generation completes.
        losingLock = false;
        confirm();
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
            await act(async () => {
                release.resolve();
                await switching;
                await vi.waitFor(() => expect(anchor).toHaveBeenCalledOnce());
            });
        }
        await screen.findByText('Завантаження копії запущено.');
        expect(outcomes).toEqual([{ status: 503, attachment: false }, { status: 200, attachment: true }]);
        expect(anchor).toHaveBeenCalledOnce();
        expect(openDownload).toHaveBeenCalledOnce();
        expect((await switching).decision).toBe('ready');
        const afterSwitchAdmission = vi.fn(async () => {});
        expect(await withLease(source, afterSwitchAdmission)).toBe(false);
        expect(afterSwitchAdmission).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Зберегти зашифровану копію' }));
        await act(async () => {
            confirm();
            await vi.waitFor(() => expect(outcomes).toHaveLength(3));
        });
        await screen.findByText('Дію не підтверджено. Перевір стан підключення перед повтором.');
        expect(outcomes[2]).toEqual({ status: 503, attachment: false });
        expect(anchor).toHaveBeenCalledOnce();
    } finally {
        release.resolve();
        releaseLostRun.resolve();
        anchor.mockRestore();
        URL.createObjectURL = createUrl;
        URL.revokeObjectURL = revokeUrl;
        await Promise.allSettled([admin, source, other, leaseClient, switchClient, reader].map(c => c.$disconnect()));
    }
}, 15000);
