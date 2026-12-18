import 'server-only';
import { randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { z } from 'zod';
import { decideDatabaseSwitch, type DatabaseCatalog, type SwitchDecision } from './catalog-policy';
import { advanceSwitch, type DeploymentObservation, type SwitchState } from './switch-state';

const dbId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const rev = z.number().int().min(0).max(2147483647);
const catalogSchema = z.object({
    revision: rev,
    activeDatabaseId: dbId,
    entries: z.array(z.object({
        id: dbId, label: z.string().min(1).max(200), revision: rev,
        state: z.enum(['active', 'restored', 'retired', 'restoring', 'deleting']),
        managed: z.boolean(), retentionHold: z.boolean(),
    }).strict()).min(1).max(100),
}).strict();
const phase = z.enum(['freeze', 'activate-target', 'verify-target', 'open-target',
    'rollback', 'verify-original', 'open-original', 'done', 'rolled-back', 'needs-recovery']);
const workerCount = z.union([z.literal(0), z.literal(1)]);
const stateSchema = z.object({
    phase, originalId: dbId, targetId: dbId, activeId: dbId, revision: rev, expectedWorkerCount: workerCount,
}).strict();
const eventSchema = z.object({
    revision: rev, type: z.enum(['writes-frozen', 'deployment-started', 'healthy', 'writes-enabled', 'failure']),
    observedDatabaseId: dbId.optional(), workerCount: z.number().int().min(0).max(1).optional(),
}).strict();
const intentSchema = z.object({
    fromId: dbId, toId: dbId, toRevision: rev, catalogRevision: rev, confirmation: dbId,
}).strict();
type Args = Parameters<typeof decideDatabaseSwitch>[0];
export type TrustedSwitchInput = Omit<Args, 'catalog' | 'operationInProgress' | 'nowMs' | 'freshnessMs'> & {
    expectedWorkerCount: 0 | 1;
};
type RawRow = { revision: number; catalog: unknown; operation_id: string | null; operation: unknown };
export type RegistryView = {
    revision: number;
    catalog: DatabaseCatalog;
    operation: { id: string; state: SwitchState } | null;
};

function decode(row: RawRow | undefined): RegistryView | null {
    if (!row || !rev.safeParse(row.revision).success) return null;
    const catalog = catalogSchema.safeParse(row.catalog);
    if (!catalog.success || catalog.data.revision > row.revision) return null;
    const entries = catalog.data.entries;
    const active = entries.filter(e => e.state === 'active');
    if (new Set(entries.map(e => e.id)).size !== entries.length || active.length !== 1
        || active[0].id !== catalog.data.activeDatabaseId) return null;
    if (row.operation_id === null) return row.operation === null
        ? { revision: row.revision, catalog: catalog.data, operation: null } : null;
    const state = stateSchema.safeParse(row.operation);
    if (!state.success || !z.uuid().safeParse(row.operation_id).success || state.data.revision !== row.revision
        || state.data.originalId === state.data.targetId || state.data.originalId !== active[0].id
        || !entries.some(e => e.id === state.data.targetId)
        || ![state.data.originalId, state.data.targetId].includes(state.data.activeId)
        || state.data.phase === 'done' || state.data.phase === 'rolled-back') return null;
    return { revision: row.revision, catalog: catalog.data, operation: { id: row.operation_id, state: state.data } };
}

/** Server-only storage. Supply a separately configured control Prisma client.
 * Deliberately no DDL, application-db fallback, network deploy, or web endpoint.
 * Only the future trusted orchestrator may supply gate attestations or observations.
 */
export class PostgresControlRegistry {
    private readonly installationId: string;

    constructor(private readonly control: Pick<PrismaClient, '$queryRaw' | '$transaction'>, installationId: string) {
        this.installationId = z.uuid().parse(installationId);
    }

    async read(): Promise<RegistryView | null> {
        const rows = await this.control.$queryRaw<RawRow[]>`
            SELECT revision, catalog, operation_id, operation
            FROM mrnode_control.registry WHERE installation_id = ${this.installationId}::uuid
        `;
        return decode(rows[0]);
    }

    private async lock(tx: Prisma.TransactionClient) {
        const rows = await tx.$queryRaw<RawRow[]>`
            SELECT revision, catalog, operation_id, operation
            FROM mrnode_control.registry WHERE installation_id = ${this.installationId}::uuid FOR UPDATE
        `;
        return decode(rows[0]);
    }

    private async write(tx: Prisma.TransactionClient, prev: RegistryView, catalog: DatabaseCatalog,
        id: string, state: SwitchState, release: boolean) {
        const changed = await tx.$executeRaw`
            UPDATE mrnode_control.registry
            SET revision = ${state.revision}, catalog = ${JSON.stringify(catalog)}::jsonb,
                operation_id = ${release ? null : id}::uuid,
                operation = ${release ? null : JSON.stringify(state)}::jsonb
            WHERE installation_id = ${this.installationId}::uuid AND revision = ${prev.revision}
        `;
        if (changed !== 1) throw new Error('Control registry revision changed');
        await tx.$executeRaw`
            INSERT INTO mrnode_control.switch_audit (installation_id, revision, operation_id, phase, active_database_id)
            VALUES (${this.installationId}::uuid, ${state.revision}, ${id}::uuid, ${state.phase}, ${state.activeId})
        `;
    }

    async startSwitch(input: TrustedSwitchInput): Promise<
        { decision: Exclude<SwitchDecision, 'ready'> } | { decision: 'ready'; operationId: string; state: SwitchState }
    > {
        if (!intentSchema.safeParse(input.intent).success || !workerCount.safeParse(input.expectedWorkerCount).success
            || input.authorizedOwner !== true || input.reauthenticated !== true || input.deploymentSupported !== true) {
            return { decision: 'unavailable' };
        }
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row || row.revision >= 2147483631) return { decision: 'unavailable' } as const;
            const decision = decideDatabaseSwitch({
                ...input, catalog: row.catalog, operationInProgress: row.operation !== null,
                nowMs: Date.now(), freshnessMs: 30 * 60 * 1000,
            });
            if (decision !== 'ready') return { decision };
            const operationId = randomUUID();
            const state: SwitchState = {
                phase: 'freeze', revision: row.revision + 1,
                originalId: row.catalog.activeDatabaseId, activeId: row.catalog.activeDatabaseId,
                targetId: input.intent.toId, expectedWorkerCount: input.expectedWorkerCount,
            };
            await this.write(tx, row, row.catalog, operationId, state, false);
            return { decision, operationId, state };
        });
    }

    async recordObservation(operationId: string, event: DeploymentObservation): Promise<SwitchState | null> {
        if (!z.uuid().safeParse(operationId).success || !eventSchema.safeParse(event).success) return null;
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row?.operation || row.operation.id !== operationId) return null;
            const next = advanceSwitch(row.operation.state, event);
            if (!next || !rev.safeParse(next.revision).success) return null;
            const done = next.phase === 'done';
            const release = done || next.phase === 'rolled-back';
            // Readable catalog only claims promotion when the worker confirms
            // writes opened. Before then the operation shows live transition.
            const catalog = done ? {
                revision: next.revision, activeDatabaseId: next.targetId,
                entries: row.catalog.entries.map(entry => entry.id === next.originalId
                    ? { ...entry, state: 'retired' as const, revision: next.revision, retentionHold: true }
                    : entry.id === next.targetId
                        ? { ...entry, state: 'active' as const, revision: next.revision } : entry),
            } : row.catalog;
            await this.write(tx, row, catalog, operationId, next, release);
            return next;
        });
    }
}
