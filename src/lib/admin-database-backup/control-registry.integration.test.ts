// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, describe, expect, it } from 'vitest';
import { PostgresControlRegistry, type TrustedSwitchInput } from './control-registry';

import { PostgresBackupAttemptWindow } from './reauth-window';

const url = process.env.MRNODE_CONTROL_TEST_URL;
const enabled = process.env.MRNODE_CONTROL_TEST_DB === '1';
if (enabled && (!url || !/^postgresql:\/\/audit@127\.0\.0\.1:55432\/mrnode_control_test$/.test(url))) {
    throw new Error('An isolated loopback control fixture database is required');
}
const client = enabled && url ? new PrismaClient({ datasources: { db: { url } } }) : null;
afterAll(async () => { await client?.$disconnect(); });

async function fixture() {
    const id = randomUUID(), ctrl = client!;
    const catalog = { revision: 0, activeDatabaseId: 'old', entries: [
        { id: 'old', label: 'Synthetic old database', revision: 0, state: 'active', managed: true, retentionHold: false },
        { id: 'new', label: 'Synthetic restored database', revision: 0, state: 'restored', managed: true, retentionHold: false },
    ] };
    await ctrl.$executeRaw`
        INSERT INTO mrnode_control.registry (installation_id, catalog) VALUES (${id}::uuid, ${JSON.stringify(catalog)}::jsonb)
    `;
    const registry = new PostgresControlRegistry(ctrl, id);
    const input = (from = 'old', to = 'new', catalogRevision = 0, initialRevision = 0): TrustedSwitchInput => ({
        intent: { fromId: from, toId: to, toRevision: initialRevision, catalogRevision, confirmation: to },
        authorizedOwner: true, reauthenticated: true, deploymentSupported: true, expectedWorkerCount: 1,
        currentRecovery: { databaseId: from, databaseRevision: initialRevision, checkedAtMs: Date.now(),
            downloadable: true, testedRestoration: true },
        targetVerification: { databaseId: to, databaseRevision: initialRevision, checkedAtMs: Date.now(),
            isolated: true, schemaCompatible: true, backgroundSyncDisabled: true },
    });
    const audit = () => ctrl.$queryRaw<Array<{revision: number; phase: string}>>`
        SELECT revision, phase FROM mrnode_control.switch_audit WHERE installation_id = ${id}::uuid ORDER BY revision
    `;
    return { id, registry, input, audit };
}

describe.skipIf(!enabled)('independent PostgreSQL database connection registry', () => {
    it('rejects missing installation, missing reauthentication, and stale proof', async () => {
        const f = await fixture();
        expect(await new PostgresControlRegistry(client!, randomUUID()).read()).toBeNull();
        expect(await f.registry.startSwitch({ ...f.input(), reauthenticated: false })).toEqual({ decision: 'unavailable' });
        const input = f.input();
        input.targetVerification!.checkedAtMs -= 31 * 60 * 1000;
        expect(await f.registry.startSwitch(input)).toEqual({ decision: 'needs-verified-restore' });
        expect(await f.audit()).toEqual([]);
    });

    it('persists an exclusive switch across two clients and rejects replay', async () => {
        const f = await fixture();
        const otherClient = new PrismaClient({ datasources: { db: { url: url! } } });
        try {
            const other = new PostgresControlRegistry(otherClient, f.id);
            const results = await Promise.all([f.registry.startSwitch(f.input()), other.startSwitch(f.input())]);
            expect(results.map(r => r.decision).sort()).toEqual(['ready', 'unavailable']);
            const winner = results.find(r => r.decision === 'ready');
            if (winner?.decision !== 'ready') throw new Error('Expected admitted switch');
            expect((await other.read())?.operation?.id).toBe(winner.operationId);
            const event = { revision: 1, type: 'writes-frozen' as const, observedDatabaseId: 'old', workerCount: 0 };
            expect(await other.recordObservation(randomUUID(), event)).toBeNull();
            expect((await other.recordObservation(winner.operationId, event))?.phase).toBe('activate-target');
            expect(await f.registry.recordObservation(winner.operationId, event)).toBeNull();
            expect((await f.audit()).map(x => x.revision)).toEqual([1, 2]);
        } finally { await otherClient.$disconnect(); }
    });

    it('promotes only after exact target verification and supports a separately authorized return', async () => {
        const f = await fixture();
        for (const [from, to, oldRevision] of [['old', 'new', 0], ['new', 'old', 5]] as const) {
            const start = await f.registry.startSwitch(f.input(from, to, oldRevision, oldRevision));
            if (start.decision !== 'ready') throw new Error(start.decision);
            const record = (revision: number, type: 'writes-frozen' | 'deployment-started' | 'healthy' | 'writes-enabled', 
                observedDatabaseId?: string, workerCount?: number) =>
                f.registry.recordObservation(start.operationId, { revision, type, observedDatabaseId, workerCount });
            await record(oldRevision + 1, 'writes-frozen', from, 0);
            await record(oldRevision + 2, 'deployment-started');
            expect(await record(oldRevision + 3, 'healthy', from, 0)).toBeNull();
            await record(oldRevision + 3, 'healthy', to, 0);
            expect((await f.registry.read())?.catalog.activeDatabaseId).toBe(from);
            expect(await record(oldRevision + 4, 'writes-enabled', to, 0)).toBeNull();
            expect((await record(oldRevision + 4, 'writes-enabled', to, 1))?.phase).toBe('done');
            const read = await f.registry.read();
            expect(read?.operation).toBeNull();
            expect(read?.catalog.activeDatabaseId).toBe(to);
            expect(read?.catalog.entries.find(x => x.id === from)).toMatchObject({ retentionHold: true, state: 'retired' });
        }
        expect((await f.audit()).map(x => x.revision)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    it('restores the original and releases the slot only after verified pre-write rollback', async () => {
        const f = await fixture();
        const start = await f.registry.startSwitch(f.input());
        if (start.decision !== 'ready') throw new Error(start.decision);
        const observe = (event: Parameters<typeof f.registry.recordObservation>[1]) =>
            f.registry.recordObservation(start.operationId, event);
        await observe({ revision: 1, type: 'writes-frozen', observedDatabaseId: 'old', workerCount: 0 });
        await observe({ revision: 2, type: 'deployment-started' });
        expect((await observe({ revision: 3, type: 'failure' }))?.phase).toBe('rollback');
        await observe({ revision: 4, type: 'deployment-started' });
        expect(await observe({ revision: 5, type: 'healthy', observedDatabaseId: 'new', workerCount: 0 })).toBeNull();
        await observe({ revision: 5, type: 'healthy', observedDatabaseId: 'old', workerCount: 0 });
        expect((await observe({ revision: 6, type: 'writes-enabled', observedDatabaseId: 'old', workerCount: 1 }))?.phase)
            .toBe('rolled-back');
        expect(await f.registry.read()).toMatchObject({ operation: null, catalog: { activeDatabaseId: 'old' } });
        expect((await f.audit()).at(-1)?.phase).toBe('rolled-back');
    });

    it('does not release the exclusive slot if recovery is needed', async () => {
        const f = await fixture();
        const start = await f.registry.startSwitch(f.input());
        if (start.decision !== 'ready') throw new Error(start.decision);
        const end = await f.registry.recordObservation(start.operationId, { revision: 1, type: 'failure' });
        expect(end?.phase).toBe('needs-recovery');
        expect(await f.registry.startSwitch(f.input())).toEqual({ decision: 'unavailable' });
        expect((await f.registry.read())?.operation?.state.phase).toBe('needs-recovery');
        expect((await f.audit()).map(x => x.phase)).toEqual(['freeze', 'needs-recovery']);
    });

    it('shares eight attempts across two workers and reopens an expired window', async () => {
        const { id } = await fixture();
        const otherClient = new PrismaClient({ datasources: { db: { url: url! } } });
        try {
            const first = new PostgresBackupAttemptWindow(client!, id);
            const other = new PostgresBackupAttemptWindow(otherClient, id);
            const claimed = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? other : first).claim()));
            expect(claimed.filter(Boolean)).toHaveLength(8);
            expect(await first.claim()).toBe(false);
            await client!.$executeRaw`
                UPDATE mrnode_control.reauth_window SET blocked_until = statement_timestamp() - INTERVAL '1 second'
                WHERE installation_id = ${id}::uuid
            `;
            expect(await other.claim()).toBe(true);
            const rows = await client!.$queryRaw<Array<{ attempts: number }>>`
                SELECT attempts FROM mrnode_control.reauth_window WHERE installation_id = ${id}::uuid
            `;
            expect(rows[0]?.attempts).toBe(1);
        } finally { await otherClient.$disconnect(); }
    });

    it('rejects a corrupt persisted catalog with duplicate identifiers', async () => {
        const { id, registry, input } = await fixture();
        await client!.$executeRaw`
            UPDATE mrnode_control.registry
            SET catalog = jsonb_set(catalog, '{entries,1,id}', '"old"'::jsonb)
            WHERE installation_id = ${id}::uuid
        `;
        expect(await registry.read()).toBeNull();
        expect(await registry.startSwitch(input())).toEqual({ decision: 'unavailable' });
    });
});
