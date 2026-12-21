// @vitest-environment node
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SyntheticDatabase, type FixtureId } from '../../../test-support/database-switch-rehearsal';
import { PostgresControlRegistry } from './control-registry';
import { PostgresBackupAttemptWindow } from './reauth-window';
import { withBackupReauthentication } from './protected-command';
import type { DeploymentObservation, SwitchState } from './switch-state';

const enabled = process.env.MRNODE_SWITCH_REHEARSAL === '1';
const url = 'postgresql://audit@127.0.0.1:55432/mrnode_rehearsal_control';
let control: PrismaClient, original: SyntheticDatabase, restored: SyntheticDatabase;
const owner = { id: 'synthetic-owner', email: 'owner@example.invalid', sessionVersion: 1 };
const password = 'synthetic only: no live auth';
let passwordHash: string;
beforeAll(async () => {
    if (!enabled) return;
    control = new PrismaClient({ datasources: { db: { url } } });
    original = new SyntheticDatabase('original');
    restored = new SyntheticDatabase('restored');
    passwordHash = await bcrypt.hash(password, 4);
});
afterAll(async () => { if (enabled) await Promise.all([control.$disconnect(), original.close(), restored.close()]); });

describe.skipIf(!enabled)('synthetic rehearsal: restored data and fenced switching', () => {
    it('restores the sample, switches and returns before new writes; blocks stale rollback after newer writes or access revocation', async () => {
        const installation = randomUUID();
        const catalog = { revision: 0, activeDatabaseId: 'original', entries: [
            { id: 'original', state: 'active', managed: true, retentionHold: false, label: 'Original fixture', revision: 0 },
            { id: 'restored', state: 'restored', managed: true, retentionHold: false, label: 'Restored fixture', revision: 0 },
        ] };
        await control.$executeRaw`INSERT INTO mrnode_control.registry (installation_id, catalog)
            VALUES (${installation}::uuid, ${JSON.stringify(catalog)}::jsonb)`;
        const registry = new PostgresControlRegistry(control, installation);
        const attempts = new PostgresBackupAttemptWindow(control, installation);
        const sources = { original, restored };
        const activeAtStart = await original.setWritable(true);
        const initial = await original.inspect(), copy = await restored.inspect();
        expect(copy.record).toEqual(initial.record);
        expect(copy.access).toEqual(initial.access);
        expect(copy.access).toContainEqual({ subject: 'revoked-before-copy', allowed: false });
        expect(copy.workerCount).toBe(0);

        async function switchTo(from: FixtureId, to: FixtureId, expectedEpoch: number) {
            const view = (await registry.read())!;
            const current = view.catalog.entries.find(e => e.id === from)!;
            const target = view.catalog.entries.find(e => e.id === to)!;
            const intent = { fromId: from, toId: to, toRevision: target.revision, catalogRevision: view.catalog.revision, confirmation: to };
            return withBackupReauthentication({ password, command: { kind: 'switch', ...intent } }, {
                currentOwner: async () => owner, claimAttempt: () => attempts.claim(),
                credentialFor: async () => ({ sessionVersion: 1, passwordHash }),
                comparePassword: bcrypt.compare,
            }, async command => {
                if (command.kind !== 'switch') throw new Error('Only the synthetic switching command is wired');
                const { fromId, toId, toRevision, catalogRevision, confirmation } = command;
                const checkedAtMs = Date.now();
                const admitted = await registry.startSwitch({
                    intent: { fromId, toId, toRevision, catalogRevision, confirmation }, authorizedOwner: true, reauthenticated: true, deploymentSupported: true, expectedWorkerCount: 1,
                    currentRecovery: { databaseId: from, databaseRevision: current.revision, checkedAtMs,
                        downloadable: true, testedRestoration: true },
                    targetVerification: { databaseId: to, databaseRevision: target.revision, checkedAtMs,
                        isolated: true, schemaCompatible: true, backgroundSyncDisabled: true },
                });
                if (admitted.decision !== 'ready') throw new Error(admitted.decision);
                // The gate proofs here are synthetic fixture inputs; the rehearsal never attests production state.
                const source = sources[from], destination = sources[to];
                const { operationId } = admitted;
                let state: SwitchState = admitted.state;
                async function observe(event: Omit<DeploymentObservation, 'revision'>) {
                    const result = await registry.recordObservation(operationId, { ...event, revision: state.revision });
                    if (!result) throw new Error('Synthetic transition was not recorded');
                    state = result;
                }

                await source.setWritable(false);
                const sourceState = await source.inspect(), targetState = await destination.inspect();
                expect(sourceState.workerCount).toBe(0);
                expect(targetState.workerCount).toBe(0);
                expect(await source.save(expectedEpoch, 'stale-worker', 'must not write')).toBe(false);
                await observe({ type: 'writes-frozen', observedDatabaseId: sourceState.id, workerCount: sourceState.workerCount });

                if (JSON.stringify(sourceState.record) !== JSON.stringify(targetState.record) ||
                    JSON.stringify(sourceState.access) !== JSON.stringify(targetState.access)) {
                    await observe({ type: 'failure' });
                    await observe({ type: 'deployment-started' });
                    await observe({ type: 'healthy', observedDatabaseId: sourceState.id, workerCount: sourceState.workerCount });
                    await source.setWritable(true);
                    await observe({ type: 'writes-enabled', observedDatabaseId: source.id, workerCount: (await source.inspect()).workerCount });
                    return { active: from, phase: state.phase, diverged: true };
                }
                await observe({ type: 'deployment-started' });
                await observe({ type: 'healthy', observedDatabaseId: targetState.id, workerCount: targetState.workerCount });
                await destination.setWritable(true);
                expect(await source.save(expectedEpoch, 'old-worker-overlap', 'must not write')).toBe(false);
                const final = await destination.inspect();
                await observe({ type: 'writes-enabled', observedDatabaseId: final.id, workerCount: final.workerCount });
                return { active: to, phase: state.phase, diverged: false };
            });
        }

        expect(await switchTo('original', 'restored', activeAtStart)).toEqual({
            status: 'submitted', result: { active: 'restored', phase: 'done', diverged: false },
        });
        const restoredEpoch = (await restored.inspect()).epoch;
        expect(await switchTo('restored', 'original', restoredEpoch)).toMatchObject({ result: { phase: 'done', active: 'original' } });
        const returnedEpoch = (await original.inspect()).epoch;
        expect(await switchTo('original', 'restored', returnedEpoch)).toMatchObject({ result: { phase: 'done', active: 'restored' } });

        const epoch = (await restored.inspect()).epoch;
        expect(await restored.save(epoch, 'new-after-switch', 'має залишитися')).toBe(true);
        expect(await restored.revoke(epoch, 'member')).toBe(true);
        expect(await switchTo('restored', 'original', epoch)).toMatchObject({
            status: 'submitted', result: { active: 'restored', phase: 'rolled-back', diverged: true },
        });
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('restored');
        expect((await restored.inspect()).record).toContainEqual({ id: 'new-after-switch', value: 'має залишитися' });
        expect((await restored.inspect()).access).toContainEqual({ subject: 'member', allowed: false });
        expect((await original.inspect()).workerCount).toBe(0);
        expect((await restored.inspect()).workerCount).toBe(1);
    });
    it('waits for an already-running worker before freezing, then rejects old worker and normal writes', async () => {
        const epoch = await original.setWritable(true);
        let release!: () => void;
        let admitted!: (pid: number) => void;
        const hold = new Promise<void>(resolve => { release = resolve; });
        const workerPid = new Promise<number>(resolve => { admitted = resolve; });
        const worker = original.drainFixtureWorker(epoch, hold, admitted);
        let freeze: Promise<number> | undefined;
        try {
            const pid = await Promise.race([workerPid, worker.then(() => {
                throw new Error('Synthetic worker finished before signalling admission');
            })]);
            freeze = original.setWritable(false);
            // Observe PostgreSQL waiting on the actual worker rather than relying
            // on timing or guessing whether the second transaction has started.
            let blocked = false;
            for (let attempt = 0; attempt < 40; attempt++) {
                if (await original.hasBlockedFenceRequest(pid)) { blocked = true; break; }
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            expect(blocked).toBe(true);
        } finally {
            release();
            await Promise.all([worker, freeze]);
        }
        expect(await worker).toBe(true);
        const state = await original.inspect();
        expect(state).toMatchObject({ writable: false, workerCount: 0, epoch: epoch + 1 });
        expect(state.record).toContainEqual({
            id: 'in-flight-during-freeze', value: 'committed before the freeze completed',
        });
        expect(await original.save(epoch, 'stale-worker-after-freeze', 'denied')).toBe(false);
        expect(await original.revoke(epoch + 1, 'member')).toBe(false);
        expect((await original.inspect()).access).toEqual(state.access);
    }, 15000);
});
