import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { PostgresControlRegistry } from './control-registry';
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
type Identity = { db: string; cluster: string };
async function observePhysical(client: PrismaClient) {
    const [id] = await client.$queryRaw<Identity[]>`
        SELECT current_database() AS db, system_identifier::text AS cluster FROM pg_control_system()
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
            if (actual?.cluster !== syntheticIdentity.cluster || actual.db !== syntheticIdentity.db) return false;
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
