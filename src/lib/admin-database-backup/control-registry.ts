import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import { z } from 'zod';
import { decideDatabaseSwitch, decideDatabaseDeletion, planPermanentPromotion, type DatabaseCatalog, type SwitchDecision, type IndependentRecoveryProof, type PermanentPromotionIntent, type PermanentPromotionDecision, type DeleteIntent } from './catalog-policy';
import { bindVerifiedRecovery, compareRecoveryAccess, type AccessSnapshot } from './recovery-access';
import { isRecoveryCoverageComplete } from './recovery-coverage';
import { advanceSwitch, type DeploymentObservation, type SwitchState } from './switch-state';
import {isRecoveryProviderResource} from './provider-resource-id.mjs';
import type { RecoveryLaunchChallenge } from './runtime-launch-gate';
import type { BootstrapRequest } from './runtime-bootstrap';
import {hasOrdinaryRollbackApproval,isRollbackPhase} from './rollback-approval';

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
    phase, originalId: dbId, targetId: dbId, activeId: dbId, revision: rev, expectedWorkerCount: workerCount, emergencyReleaseId:z.uuid().optional(),
}).strict();
const eventSchema = z.object({
    revision: rev, type: z.enum(['writes-frozen', 'deployment-started', 'healthy', 'writes-enabled', 'failure']),
    observedDatabaseId: dbId.optional(), workerCount: z.number().int().min(0).max(1).optional(),
}).strict();
const intentSchema = z.object({
    fromId: dbId, toId: dbId, toRevision: rev, catalogRevision: rev, confirmation: dbId,
}).strict();
const permanentIntentSchema = z.object({
    activeDatabaseId: dbId, activeRevision: rev, retiredDatabaseId: dbId, retiredRevision: rev,
    catalogRevision: rev, confirmation: dbId,
}).strict();

type Args = Parameters<typeof decideDatabaseSwitch>[0];
export type TrustedSwitchInput = Omit<Args, 'catalog' | 'operationInProgress' | 'nowMs' | 'freshnessMs'> & {
    expectedWorkerCount: 0 | 1;
};
type PermanentChange = { intent:PermanentPromotionIntent; actorAccountId:string; authorizedOwner:boolean; reauthenticated:boolean };
type ObservationRow = {
    database_id:string; database_revision:number; access_epoch:number; checked_at:Date;
    verified_separate_restore:boolean; outside_database_instance:boolean; active_connection_healthy:boolean;
    candidate_snapshot:AccessSnapshot;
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
        || state.data.phase === 'done' || state.data.phase === 'rolled-back'
        || (state.data.emergencyReleaseId && (state.data.emergencyReleaseId!==row.operation_id||state.data.expectedWorkerCount!==0||['rollback','verify-original','open-original'].includes(state.data.phase)))) return null;
    return { revision: row.revision, catalog: catalog.data, operation: { id: row.operation_id, state: state.data } };
}

/** Exclusive read for a backup, sharing the switch/promotion registry row.
 * NOWAIT rejects competing operations instead of accumulating export requests.
 * Only an independent control database client may be used. */
export async function lockBackupRegistryView(tx: Prisma.TransactionClient, installationId: string, waitForPriorClaim=false) {
    // Only post-provision issuance may wait on the bounded DB transaction:
    // a racing losing claimant can briefly lock the row after the winner
    // provisioned its target. Still revalidate all revisions before commit.
    const rows = waitForPriorClaim?await tx.$queryRaw<RawRow[]>`
        SELECT revision, catalog, operation_id, operation
        FROM mrnode_control.registry WHERE installation_id = ${installationId}::uuid FOR UPDATE
    `:await tx.$queryRaw<RawRow[]>`
        SELECT revision, catalog, operation_id, operation
        FROM mrnode_control.registry WHERE installation_id = ${installationId}::uuid FOR UPDATE NOWAIT
    `;
    return decode(rows[0]);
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

    /** Releases one rollback hold and records it atomically. No physical database action.
     * The trusted caller obtains the recovery attestation independently of the browser.
     */
    async makeActivePermanent(input: PermanentChange & { recovery: IndependentRecoveryProof | null }) {
        // Retained for standalone fixtures only. Web handlers must use the registered-evidence path.
        return this.confirmPermanent(input,async () => input.recovery);
    }

    async makeActivePermanentWithAuthority(input: PermanentChange) {
        return this.confirmPermanent(input,async tx => {
            // Operator evidence is read from the separately provisioned control DB.
            // The lock is held through the catalog update and its audit insert.
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(
                hashtextextended(${this.installationId}::text, 31991::bigint))) AS recovery_lease`;
            const authority = (await tx.$queryRaw<Array<{access_epoch:number;complete:boolean;coverage_version:string|null;coverage_mask:number;snapshot:AccessSnapshot}>>`
                SELECT access_epoch, complete, coverage_version, coverage_mask, snapshot FROM mrnode_control.recovery_authority
                WHERE installation_id = ${this.installationId}::uuid
            `)[0];
            if (!authority?.complete || !isRecoveryCoverageComplete(authority.coverage_version,authority.coverage_mask)) return null;
            const observed = (await tx.$queryRaw<Array<ObservationRow>>`
                SELECT database_id, database_revision, access_epoch, checked_at, verified_separate_restore,
                       outside_database_instance, active_connection_healthy, candidate_snapshot
                FROM mrnode_control.recovery_observation
                WHERE installation_id = ${this.installationId}::uuid AND database_id = ${input.intent.activeDatabaseId}
                    AND database_revision = ${input.intent.activeRevision}
            `)[0];
            if (!observed) return null;
            return bindVerifiedRecovery({
                active:{id:input.intent.activeDatabaseId,revision:input.intent.activeRevision},
                observed:{
                    databaseId:observed.database_id,databaseRevision:observed.database_revision,
                    authorizationEpoch:observed.access_epoch,checkedAtMs:observed.checked_at.getTime(),
                    separateRestoreVerified:observed.verified_separate_restore,outsideDatabaseInstance:observed.outside_database_instance,
                    activeConnectionHealthy:observed.active_connection_healthy,
                },
                candidate:observed.candidate_snapshot,
                authority:{snapshot:authority.snapshot,epoch:authority.access_epoch,complete:true,independentlyCollected:true},
                currentAuthorizationEpoch:authority.access_epoch,nowMs:Date.now(),
            });
        });
    }

    private async confirmPermanent(input: PermanentChange, resolveRecovery: (tx: Prisma.TransactionClient)=>Promise<IndependentRecoveryProof|null>)
        : Promise<{decision: Exclude<PermanentPromotionDecision,'ready'>} | {decision:'ready'; catalog:DatabaseCatalog}> {
        if (!input.authorizedOwner || !input.reauthenticated || !dbId.safeParse(input.actorAccountId).success
            || !permanentIntentSchema.safeParse(input.intent).success) return {decision:'unavailable'};
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row || row.revision >= 2147483647) return {decision:'unavailable'} as const;
            const { intent } = input;
            if (row.operation) return {decision:'unavailable'} as const;
            const recovery = await resolveRecovery(tx);
            const plan = planPermanentPromotion({ ...input, recovery, catalog:row.catalog,
                operationInProgress: row.operation !== null, nowMs:Date.now() });
            if (plan.decision !== 'ready') return plan;
            if (!recovery) throw new Error('Recovery proof missing');
            const revision = row.revision + 1;
            const catalog: DatabaseCatalog = { ...plan.catalog, revision, entries:plan.catalog.entries.map(e =>
                e.id===intent.retiredDatabaseId ? {...e,revision} : e) };
            const changed = await tx.$executeRaw`
                UPDATE mrnode_control.registry
                SET revision = ${revision}, catalog = ${JSON.stringify(catalog)}::jsonb
                WHERE installation_id = ${this.installationId}::uuid AND revision = ${row.revision}
                  AND operation_id IS NULL
            `;
            if (changed !== 1) throw new Error('Control registry revision changed');
            const inserted = await tx.$executeRaw`
                INSERT INTO mrnode_control.permanent_promotion_audit
                    (installation_id, revision, active_database_id, previous_database_id, actor_account_id, backup_verified_at)
                VALUES (${this.installationId}::uuid, ${revision}, ${intent.activeDatabaseId}, ${intent.retiredDatabaseId},
                    ${input.actorAccountId}, ${new Date(recovery.checkedAtMs)})
            `;
            if (inserted !== 1) throw new Error('Promotion audit unavailable');
            return {decision:'ready',catalog};
        });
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

    /** Reserved emergency release, separate from healthy-source admission.
     * Source has a positive independent fence; never authorize rollback to it.
     * Candidate is visible only as a transitioning restored entry; the active
     * pointer remains old until independently confirmed runtime traffic. */
    async startEmergencySwitch(releaseId:string){
        if(!z.uuid().safeParse(releaseId).success)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row||row.operation||row.revision!==row.catalog.revision||row.revision>=2147483631||row.catalog.entries.length>=100)return null;
            const [release]=await tx.$queryRaw<Array<{restore_id:string;claim_id:string;catalog_revision:number;source_id:string;target_id:string;target_resource:string;approval_digest:string;owner_fingerprint:string;key_generation:number}>>`
                SELECT e.restore_id::text,e.claim_id::text,e.catalog_revision,e.manifest->>'sourceEntryId' AS source_id,e.manifest->>'targetEntryId' AS target_id,
                    e.manifest->>'targetResource' AS target_resource,e.approval_digest,i.key_fingerprint AS owner_fingerprint,i.generation AS key_generation
                FROM mrnode_control.emergency_release e JOIN mrnode_control.restore_request r ON r.restore_id=e.restore_id AND r.emergency_claim_id=e.claim_id
                JOIN mrnode_control.owner_recovery_identity i ON i.installation_id=e.installation_id
                WHERE e.installation_id=${this.installationId}::uuid AND e.release_id=${releaseId}::uuid AND e.started_at IS NULL AND e.completed_at IS NULL
                    AND e.reserved_at>clock_timestamp()-interval '2 minutes' AND (e.manifest->>'expiresAt')::bigint>extract(epoch FROM clock_timestamp())*1000
                    AND r.emergency_verified_at IS NOT NULL AND r.emergency_promoted_at IS NULL AND r.completed_at IS NULL
                    AND r.target_entry_id=e.manifest->>'targetEntryId' AND r.target_resource=e.manifest->>'targetResource'
                    AND i.active AND r.owner_id=('offline:'||i.key_fingerprint) AND r.session_version=i.generation`;
            if(!release||release.catalog_revision!==row.revision||release.source_id!==row.catalog.activeDatabaseId||row.catalog.entries.some(e=>e.id===release.target_id)||
                !row.catalog.entries.some(e=>e.id===release.source_id&&e.managed)||!dbId.safeParse(release.target_id).success)return null;
            // Old authority may describe users whose access is no longer valid.
            // Invalidate under its own existing writer lock, never reuse it.
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${this.installationId}::text,31991::bigint))) AS recovery_lease`;
            await tx.$executeRaw`UPDATE mrnode_control.recovery_authority SET complete=false,coverage_mask=0,coverage_version=NULL WHERE installation_id=${this.installationId}::uuid`;
            const revision=row.revision+1,state:SwitchState={phase:'freeze',originalId:release.source_id,targetId:release.target_id,activeId:release.source_id,revision,expectedWorkerCount:0,emergencyReleaseId:releaseId};
            const catalog:DatabaseCatalog={...row.catalog,revision,entries:[...row.catalog.entries,{id:release.target_id,label:'Аварійно відновлена база',state:'restored',revision,managed:true,retentionHold:false}]};
            const marked=await tx.$executeRaw`UPDATE mrnode_control.emergency_release SET started_at=clock_timestamp() WHERE installation_id=${this.installationId}::uuid AND release_id=${releaseId}::uuid AND started_at IS NULL`;
            if(marked!==1)throw new Error('Emergency release changed');
            await this.write(tx,row,catalog,releaseId,state,false);
            return {operationId:releaseId,state};
        });}catch{return null;}
    }

    /** Actual admission path: read the exact independent proof and current
     * authorization under the registry/authority locks. No browser-supplied
     * attestation and no provider action here. The external operator still
     * reobserves both fences and access before opening writes. */
    async startSwitchWithAuthority(input:Pick<TrustedSwitchInput,'intent'|'authorizedOwner'|'reauthenticated'|'deploymentSupported'|'expectedWorkerCount'>):Promise<
        {decision:Exclude<SwitchDecision,'ready'>}|{decision:'ready';operationId:string;state:SwitchState}
    >{
        if(input.authorizedOwner!==true||input.reauthenticated!==true||input.deploymentSupported!==true||
            !intentSchema.safeParse(input.intent).success||input.expectedWorkerCount!==0)return {decision:'unavailable'};
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row||row.operation||row.revision!==row.catalog.revision||row.revision>=2147483631||row.catalog.entries.some(e=>e.state==='deleting'||e.state==='restoring'))return {decision:'unavailable'};
            const {intent}=input;
            if(intent.catalogRevision!==row.revision||intent.fromId!==row.catalog.activeDatabaseId)return {decision:'stale'};
            const active=row.catalog.entries.find(e=>e.id===intent.fromId);
            if(!active||!active.managed)return {decision:'unavailable'};
            // Recovery reservation and switch cannot overlap.
            const [pending]=await tx.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid AND completed_at IS NULL AND emergency_promoted_at IS NULL AND abandoned_at IS NULL`;
            if(pending?.n!==0)return {decision:'unavailable'};
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${this.installationId}::text,31991::bigint))) AS recovery_lease`;
            const [authority]=await tx.$queryRaw<Array<{access_epoch:number;complete:boolean;coverage_version:string|null;coverage_mask:number;snapshot:AccessSnapshot}>>`
                SELECT access_epoch,complete,coverage_version,coverage_mask,snapshot FROM mrnode_control.recovery_authority WHERE installation_id=${this.installationId}::uuid
            `;
            if(!authority?.complete||!isRecoveryCoverageComplete(authority.coverage_version,authority.coverage_mask))return {decision:'needs-verified-restore'};
            const [proof]=await tx.$queryRaw<Array<{source_recovery_checked_at:Date;target_checked_at:Date;source_archive_downloadable:boolean;source_archive_restored_separately:boolean;
                target_isolated:boolean;target_schema_compatible:boolean;target_background_disabled:boolean;access_epoch:number;target_snapshot:AccessSnapshot}>>`
                SELECT source_recovery_checked_at,target_checked_at,source_archive_downloadable,source_archive_restored_separately,
                    target_isolated,target_schema_compatible,target_background_disabled,access_epoch,target_snapshot
                FROM mrnode_control.switch_preflight WHERE installation_id=${this.installationId}::uuid AND catalog_revision=${row.revision}
                  AND source_id=${active.id} AND source_revision=${active.revision} AND target_id=${intent.toId} AND target_revision=${intent.toRevision}
            `;
            if(!proof||!proof.source_archive_downloadable||!proof.source_archive_restored_separately)return {decision:'needs-recovery-point'};
            if(proof.access_epoch!==authority.access_epoch||compareRecoveryAccess(proof.target_snapshot,{
                snapshot:authority.snapshot,epoch:authority.access_epoch,complete:true,independentlyCollected:true},authority.access_epoch)!=='ready')return {decision:'needs-verified-restore'};
            const decision=decideDatabaseSwitch({...input,catalog:row.catalog,operationInProgress:false,
                currentRecovery:{databaseId:active.id,databaseRevision:active.revision,checkedAtMs:proof.source_recovery_checked_at.getTime(),
                    downloadable:proof.source_archive_downloadable,testedRestoration:proof.source_archive_restored_separately},
                targetVerification:{databaseId:intent.toId,databaseRevision:intent.toRevision,checkedAtMs:proof.target_checked_at.getTime(),
                    isolated:proof.target_isolated,schemaCompatible:proof.target_schema_compatible,backgroundSyncDisabled:proof.target_background_disabled},
                nowMs:Date.now(),freshnessMs:30*60*1000});
            if(decision!=='ready')return {decision};
            const [artifact]=await tx.$queryRaw<Array<{complete:boolean}>>`
                SELECT source_artifact_digest=target_artifact_digest AND source_migration_digest=target_migration_digest
                    AND source_quiescent AND target_quiescent AND checked_at<=clock_timestamp()
                    AND checked_at>clock_timestamp()-interval '30 minutes' AS complete
                FROM mrnode_control.switch_access_artifact WHERE installation_id=${this.installationId}::uuid
                  AND catalog_revision=${row.revision} AND source_id=${active.id} AND source_revision=${active.revision}
                  AND target_id=${intent.toId} AND target_revision=${intent.toRevision} AND access_epoch=${authority.access_epoch}
            `;
            if(artifact?.complete!==true)return {decision:'needs-verified-restore'};

            const operationId=randomUUID(),state:SwitchState={phase:'freeze',revision:row.revision+1,
                originalId:active.id,activeId:active.id,targetId:intent.toId,expectedWorkerCount:input.expectedWorkerCount};
            await this.write(tx,row,row.catalog,operationId,state,false);
            return {decision,operationId,state};
        });}catch{return {decision:'unavailable'};}
    }

    /** Admit deletion only for the exactly confirmed inactive managed DB
     * with no retention hold and independently verified physical identity.
     * Web app cannot write proof. State becomes deleting before any effect. */
    async admitDeletion(input:{intent:DeleteIntent;actorId:string;authorizedOwner:boolean;reauthenticated:boolean}){
        const intentSchema=z.object({databaseId:dbId,databaseRevision:rev,catalogRevision:rev,confirmation:dbId}).strict();
        if(!input.authorizedOwner||!input.reauthenticated||!dbId.safeParse(input.actorId).success||!intentSchema.safeParse(input.intent).success)return {decision:'unavailable' as const};
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx),intent=input.intent;
            if(!row||row.operation||row.revision!==row.catalog.revision||row.revision>=2147483646||row.catalog.entries.some(e=>e.state==='deleting'||e.state==='restoring'))return {decision:'unavailable' as const};
            const decision=decideDatabaseDeletion({...input,catalog:row.catalog});
            if(decision!=='allowed')return {decision};
            const [pending]=await tx.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid AND completed_at IS NULL AND emergency_promoted_at IS NULL AND abandoned_at IS NULL`;
            if(pending?.n!==0)return {decision:'unavailable' as const};
            const active=row.catalog.entries.find(e=>e.id===row.catalog.activeDatabaseId);
            if(!active?.managed)return {decision:'unavailable' as const};
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${this.installationId}::text,31991::bigint))) AS recovery_lease`;
            const [proof]=await tx.$queryRaw<Array<{target_resource:string;target_database:string;checked_at:Date;inactive_fenced:boolean;active_healthy:boolean;recovery_verified:boolean}>>`
                SELECT target_resource,target_database,checked_at,inactive_fenced,active_healthy,recovery_verified FROM mrnode_control.database_deletion_observation
                WHERE installation_id=${this.installationId}::uuid AND catalog_revision=${row.revision} AND database_id=${intent.databaseId}
                AND database_revision=${intent.databaseRevision} AND active_id=${active.id} AND active_revision=${active.revision}`;
            const now=Date.now();
            if(!proof||!proof.inactive_fenced||!proof.active_healthy||!proof.recovery_verified||!proof.checked_at||
                proof.checked_at.getTime()>now||now-proof.checked_at.getTime()>30*60*1000||
                !isRecoveryProviderResource(proof.target_resource)||! /^[a-zA-Z0-9_-]{1,63}$/.test(proof.target_database))return {decision:'unavailable' as const};
            const deletionId=randomUUID(),revision=row.revision+1;
            const catalog={...row.catalog,revision,entries:row.catalog.entries.map(e=>e.id===intent.databaseId?{...e,state:'deleting' as const,revision}:e)};
            const inserted=await tx.$executeRaw`INSERT INTO mrnode_control.database_deletion_claim(deletion_id,installation_id,database_id,database_revision,catalog_revision,active_id,target_resource,target_database,actor_id)
                VALUES(${deletionId}::uuid,${this.installationId}::uuid,${intent.databaseId},${revision},${revision},${active.id},${proof.target_resource},${proof.target_database},${input.actorId})`;
            if(inserted!==1)throw new Error('Deletion unavailable');
            const changed=await tx.$executeRaw`UPDATE mrnode_control.registry SET revision=${revision},catalog=${JSON.stringify(catalog)}::jsonb
                WHERE installation_id=${this.installationId}::uuid AND revision=${row.revision} AND operation_id IS NULL`;
            if(changed!==1)throw new Error('Deletion unavailable');
            return {decision:'allowed' as const,deletionId};
        });}catch{return {decision:'unavailable' as const};}
    }

    async claimDeletion(deletionId:string){
        if(!z.uuid().safeParse(deletionId).success)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row||row.operation||row.revision!==row.catalog.revision)return null;
            const [claim]=await tx.$queryRaw<Array<{database_id:string;database_revision:number;catalog_revision:number;active_id:string;target_resource:string;target_database:string}>>`
                SELECT database_id,database_revision,catalog_revision,active_id,target_resource,target_database FROM mrnode_control.database_deletion_claim
                WHERE deletion_id=${deletionId}::uuid AND installation_id=${this.installationId}::uuid AND started_at IS NULL AND completed_at IS NULL`;
            if(!claim||claim.catalog_revision!==row.revision||claim.active_id!==row.catalog.activeDatabaseId||claim.database_id===claim.active_id||
                !row.catalog.entries.some(e=>e.id===claim.database_id&&e.revision===claim.database_revision&&e.state==='deleting'&&e.managed&&!e.retentionHold))return null;
            const changed=await tx.$executeRaw`UPDATE mrnode_control.database_deletion_claim SET started_at=clock_timestamp()
                WHERE deletion_id=${deletionId}::uuid AND installation_id=${this.installationId}::uuid AND started_at IS NULL`;
            return changed===1?{deletionId,databaseId:claim.database_id,activeId:claim.active_id,catalogRevision:claim.catalog_revision,
                targetResource:claim.target_resource,targetDatabase:claim.target_database}:null;
        });}catch{return null;}
    }

    /** Only independent physical absence observation completes a claim. */
    async completeDeletion(input:{deletionId:string;targetResource:string;targetDatabase:string;physicallyAbsent:boolean;activeHealthy:boolean}){
        if(!z.uuid().safeParse(input.deletionId).success||!input.physicallyAbsent||!input.activeHealthy)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row||row.operation||row.revision>=2147483647)return false;
            const [c]=await tx.$queryRaw<Array<{database_id:string;catalog_revision:number;active_id:string;target_resource:string;target_database:string}>>`
                SELECT database_id,catalog_revision,active_id,target_resource,target_database FROM mrnode_control.database_deletion_claim
                WHERE deletion_id=${input.deletionId}::uuid AND installation_id=${this.installationId}::uuid AND started_at IS NOT NULL AND completed_at IS NULL`;
            if(!c||c.catalog_revision!==row.revision||c.active_id!==row.catalog.activeDatabaseId||c.database_id===c.active_id||
                c.target_resource!==input.targetResource||c.target_database!==input.targetDatabase||
                !row.catalog.entries.some(e=>e.id===c.database_id&&e.state==='deleting'&&e.managed&&!e.retentionHold))return false;
            const revision=row.revision+1,catalog={...row.catalog,revision,entries:row.catalog.entries.filter(e=>e.id!==c.database_id)};
            const updated=await tx.$executeRaw`UPDATE mrnode_control.registry SET revision=${revision},catalog=${JSON.stringify(catalog)}::jsonb
                WHERE installation_id=${this.installationId}::uuid AND revision=${row.revision} AND operation_id IS NULL`;
            if(updated!==1)throw new Error('Deletion unavailable');
            const marked=await tx.$executeRaw`UPDATE mrnode_control.database_deletion_claim SET completed_at=clock_timestamp()
                WHERE deletion_id=${input.deletionId}::uuid AND installation_id=${this.installationId}::uuid AND completed_at IS NULL`;
            if(marked!==1)throw new Error('Deletion unavailable');
            return true;
        });}catch{return false;}
    }

    /** Read exact current step + prior committed deployment. Do not consume
     * a verify claim while the provider is still deploying. Existing claim
     * means an effect may have happened, so the worker must reconcile. */
    async inspectSwitchStep(){
        const current=await this.read();
        if(!current?.operation)return null;
        const {id,state}=current.operation;
        const [currentClaim]=await this.control.$queryRaw<Array<{claimed:boolean}>>`
            SELECT EXISTS(SELECT 1 FROM mrnode_control.switch_step_claim WHERE installation_id=${this.installationId}::uuid
                AND operation_id=${id}::uuid AND revision=${state.revision}) AS claimed
        `;
        const [previous]=await this.control.$queryRaw<Array<{deployment_id:string|null}>>`
            SELECT deployment_id FROM mrnode_control.switch_step_claim WHERE installation_id=${this.installationId}::uuid AND operation_id=${id}::uuid
                AND revision=${state.revision-1} AND completed_at IS NOT NULL
        `;
        return {operationId:id,state,claimed:currentClaim?.claimed!==false,previousDeploymentId:previous?.deployment_id??null};
    }

    private async verifyEmergencyAtOpen(tx:Prisma.TransactionClient,row:RegistryView){
        if(!row.operation||row.operation.state.phase!=='open-target'||!row.operation.state.emergencyReleaseId)return false;
        const releaseId=row.operation.state.emergencyReleaseId;
        const [proof]=await tx.$queryRaw<Array<{ok:boolean}>>`
            SELECT (e.started_at IS NOT NULL AND e.completed_at IS NULL AND o.source_fenced AND o.target_private AND o.access_rechecked AND o.secret_applied AND o.workers_stopped
             AND o.installation_id=e.installation_id AND o.operation_revision=${row.revision} AND o.approval_digest=e.approval_digest AND o.new_secret_fingerprint=e.manifest->>'newAuthSecretFingerprint'
             AND o.checked_at<=clock_timestamp() AND o.checked_at>clock_timestamp()-interval '5 minutes'
             AND e.manifest->>'targetEntryId'=${row.operation.state.targetId} AND e.manifest->>'sourceEntryId'=${row.operation.state.originalId}
             AND i.active AND i.generation=r.session_version AND r.owner_id=('offline:'||i.key_fingerprint)
             AND s.deployment_id=o.deployment_id AND s.completed_at IS NOT NULL
             AND NOT EXISTS(SELECT 1 FROM mrnode_control.emergency_reapproval a WHERE a.restore_id=e.restore_id AND a.verified_at IS NULL)) AS ok
            FROM mrnode_control.emergency_release e JOIN mrnode_control.emergency_release_open_observation o ON o.release_id=e.release_id
            JOIN mrnode_control.restore_request r ON r.restore_id=e.restore_id JOIN mrnode_control.owner_recovery_identity i ON i.installation_id=e.installation_id
            JOIN mrnode_control.switch_step_claim s ON s.installation_id=e.installation_id AND s.operation_id=e.release_id AND s.revision=${row.revision-1}
            WHERE e.installation_id=${this.installationId}::uuid AND e.release_id=${releaseId}::uuid AND r.emergency_promoted_at IS NULL`;
        return proof?.ok===true;
    }

    private async exactEmergencyRuntimeSecret(tx:Prisma.TransactionClient,row:RegistryView,c:RecoveryLaunchChallenge){
        if(!row.operation?.state.emergencyReleaseId)return c.authSecretFingerprint===undefined;
        const [e]=await tx.$queryRaw<Array<{expected:string}>>`SELECT manifest->>'newAuthSecretFingerprint' AS expected FROM mrnode_control.emergency_release
            WHERE installation_id=${this.installationId}::uuid AND release_id=${row.operation.state.emergencyReleaseId}::uuid AND started_at IS NOT NULL AND completed_at IS NULL`;
        return !!e&&/^[a-f0-9]{64}$/.test(e.expected)&&e.expected===c.authSecretFingerprint;
    }

    /** Independent operator only: exact, one-time owner authorization after
     * a positively observed pre-write failure. Both databases remain fenced;
     * this commits an approval, never performs a rollback or opens a role. */
    async approveOrdinaryRollback(input:{operationId:string;revision:number;catalogRevision:number;originalId:string;targetId:string;
        confirmation:string;actorId:string;authorizedOwner:boolean;reauthenticated:boolean;
        fencesCheckedAtMs:number;sourceFenced:boolean;targetFenced:boolean;workerCount:number}):Promise<boolean>{
        const now=Date.now();
        if(!z.uuid().safeParse(input.operationId).success||!rev.safeParse(input.revision).success||
            !rev.safeParse(input.catalogRevision).success||!dbId.safeParse(input.originalId).success||!dbId.safeParse(input.targetId).success||
            !dbId.safeParse(input.actorId).success||input.originalId===input.targetId||input.confirmation!==input.originalId||
            input.authorizedOwner!==true||input.reauthenticated!==true||input.sourceFenced!==true||input.targetFenced!==true||
            input.workerCount!==0||!Number.isSafeInteger(input.fencesCheckedAtMs)||input.fencesCheckedAtMs>now||now-input.fencesCheckedAtMs>60000)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx),state=row?.operation?.state;
            if(!row||!state||row.operation!.id!==input.operationId||state.phase!=='rollback'||state.emergencyReleaseId||
                row.revision!==input.revision||row.catalog.revision!==input.catalogRevision||state.activeId!==input.originalId||
                state.originalId!==input.originalId||state.targetId!==input.targetId)return false;
            const n=await tx.$executeRaw`INSERT INTO mrnode_control.ordinary_rollback_approval(installation_id,operation_id,rollback_revision,
                catalog_revision,original_id,target_id,actor_id,fences_checked_at)
                SELECT ${this.installationId}::uuid,${input.operationId}::uuid,${input.revision},${input.catalogRevision},
                    ${input.originalId},${input.targetId},${input.actorId},${new Date(input.fencesCheckedAtMs)}
                FROM mrnode_control.switch_step_claim
                WHERE installation_id=${this.installationId}::uuid AND operation_id=${input.operationId}::uuid
                    AND revision=${row.revision-1} AND phase IN ('activate-target','verify-target') AND completed_at IS NOT NULL
                    AND completed_at<=${new Date(input.fencesCheckedAtMs)}
                ON CONFLICT DO NOTHING`;
            return n===1;
        });}catch{return false;}
    }
    async verifyOrdinaryRollbackApproval(operationId:string,revision:number):Promise<boolean>{
        if(!z.uuid().safeParse(operationId).success||!rev.safeParse(revision).success)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            return !!row?.operation&&row.operation.id===operationId&&row.revision===revision&&
                await hasOrdinaryRollbackApproval(tx,this.installationId,row);
        });}catch{return false;}
    }

    /** Recheck authorization after source writes are closed, before the
     * independent operator may open target. Epoch and target snapshot must
     * still match the independent authority. If any access changed, stop. */
    async verifyTargetAuthorizationAtOpen(operationId:string,revision:number):Promise<boolean>{
        return this.verifyOpeningAuthorization(operationId,revision,'open-target');
    }
    async verifyOriginalAuthorizationAtOpen(operationId:string,revision:number):Promise<boolean>{
        return this.verifyOpeningAuthorization(operationId,revision,'open-original');
    }
    private async verifyOpeningAuthorization(operationId:string,revision:number,phase:'open-target'|'open-original'):Promise<boolean>{
        if(!z.uuid().safeParse(operationId).success||!rev.safeParse(revision).success)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row?.operation||row.operation.id!==operationId||row.revision!==revision||row.operation.state.phase!==phase)return false;
            return this.verifyOpeningAuthorizationLocked(tx,row,operationId,phase);
        });}catch{return false;}
    }
    private async verifyOpeningAuthorizationLocked(tx:Prisma.TransactionClient,row:RegistryView,operationId:string,phase:'open-target'|'open-original'):Promise<boolean>{
        if(!row.operation||row.operation.id!==operationId||row.operation.state.phase!==phase)return false;
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${this.installationId}::text,31991::bigint))) AS recovery_lease`;
            if(row.operation.state.emergencyReleaseId)return phase==='open-target'&&this.verifyEmergencyAtOpen(tx,row);
            if(phase==='open-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return false;
            const {originalId,targetId}=row.operation.state;
            const source=row.catalog.entries.find(e=>e.id===originalId),target=row.catalog.entries.find(e=>e.id===targetId);
            if(!source||!target)return false;
            const [authority]=await tx.$queryRaw<Array<{access_epoch:number;complete:boolean;coverage_version:string|null;coverage_mask:number;snapshot:AccessSnapshot}>>`
                SELECT access_epoch,complete,coverage_version,coverage_mask,snapshot FROM mrnode_control.recovery_authority WHERE installation_id=${this.installationId}::uuid`;
            const [proof]=await tx.$queryRaw<Array<{access_epoch:number;target_snapshot:AccessSnapshot}>>`
                SELECT access_epoch,target_snapshot FROM mrnode_control.switch_preflight WHERE installation_id=${this.installationId}::uuid
                AND catalog_revision=${row.catalog.revision} AND source_id=${source.id} AND source_revision=${source.revision}
                AND target_id=${target.id} AND target_revision=${target.revision}`;
            if(!authority?.complete||!proof)return false;
            const [artifact]=await tx.$queryRaw<Array<{complete:boolean}>>`
                SELECT source_artifact_digest=target_artifact_digest AND source_migration_digest=target_migration_digest
                    AND source_quiescent AND target_quiescent AND checked_at<=clock_timestamp()
                    AND checked_at>clock_timestamp()-interval '30 minutes'
                    AND checked_at>=(SELECT completed_at FROM mrnode_control.switch_step_claim WHERE installation_id=${this.installationId}::uuid
                        AND operation_id=${operationId}::uuid AND phase='freeze' AND completed_at IS NOT NULL) AS complete
                FROM mrnode_control.switch_access_artifact WHERE installation_id=${this.installationId}::uuid
                  AND catalog_revision=${row.catalog.revision} AND source_id=${source.id} AND source_revision=${source.revision}
                  AND target_id=${target.id} AND target_revision=${target.revision} AND access_epoch=${authority.access_epoch}
            `;
            return artifact?.complete===true&&isRecoveryCoverageComplete(authority.coverage_version,authority.coverage_mask)&&
                proof.access_epoch===authority.access_epoch&&compareRecoveryAccess(proof.target_snapshot,{
                    snapshot:authority.snapshot,epoch:authority.access_epoch,complete:true,independentlyCollected:true},authority.access_epoch)==='ready';
    }

    /** Durably claim one exact audited step. No time-based expiry or takeover:
     * a process may have changed the provider before it lost its connection. */
    async claimSwitchStep(operationId: string, expectedRevision: number) {
        if (!z.uuid().safeParse(operationId).success || !rev.safeParse(expectedRevision).success) return null;
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row?.operation || row.operation.id !== operationId || row.revision !== expectedRevision ||
                row.operation.state.phase === 'needs-recovery') return null;
            const state = row.operation.state;
            if(isRollbackPhase(state.phase)&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return null;
            if(state.emergencyReleaseId&&state.phase==='open-target'&&!await this.verifyEmergencyAtOpen(tx,row))return null;
            const [previous] = await tx.$queryRaw<Array<{ deployment_id: string | null }>>`
                SELECT deployment_id FROM mrnode_control.switch_step_claim
                WHERE installation_id=${this.installationId}::uuid AND operation_id=${operationId}::uuid
                  AND revision=${expectedRevision - 1} AND completed_at IS NOT NULL
            `;
            if (state.phase !== 'freeze' && !previous) return null;
            const claimId = randomUUID();
            const inserted = await tx.$executeRaw`
                INSERT INTO mrnode_control.switch_step_claim(installation_id,operation_id,revision,claim_id,phase)
                VALUES (${this.installationId}::uuid,${operationId}::uuid,${expectedRevision},${claimId}::uuid,${state.phase})
                ON CONFLICT (installation_id,operation_id,revision) DO NOTHING
            `;
            return inserted === 1 ? { claimId, state, previousDeploymentId: previous?.deployment_id ?? null } : null;
        });
    }

    /** Reserve a single waiting process for an exact unfinished OPEN claim.
     * Only a separate operator may call this after independent attestations.
     * Store no runtime URL, URL digest, key or signed permit. A lost response
     * leaves the reservation in place; never retry opening or signing. */
    async reserveRuntimeLaunch(claimId: string, challenge: RecoveryLaunchChallenge): Promise<boolean> {
        if (!z.uuid().safeParse(claimId).success || !challenge ||
            challenge.installationId !== this.installationId || !z.uuid().safeParse(challenge.operationId).success ||
            !rev.safeParse(challenge.revision).success || !dbId.safeParse(challenge.databaseId).success ||
            !/^[A-Za-z0-9_-]{1,128}$/.test(challenge.deploymentId) ||
            !/^[a-f0-9]{64}$/.test(challenge.nonce) || !/^[a-f0-9]{64}$/.test(challenge.databaseBinding)) return false;
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row?.operation || row.operation.id !== challenge.operationId || row.revision !== challenge.revision) return false;
            const state = row.operation.state;
            if(!await this.exactEmergencyRuntimeSecret(tx,row,challenge)||(state.emergencyReleaseId&&!await this.verifyEmergencyAtOpen(tx,row)))return false;
            if (state.phase !== 'open-target' && state.phase !== 'open-original') return false;
            if(state.phase==='open-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return false;
            const expected = state.phase === 'open-target' ? state.targetId : state.originalId;
            if (challenge.databaseId !== expected || state.activeId !== expected) return false;
            const [claim] = await tx.$queryRaw<Array<{claim_id:string; phase:string; completed:boolean}>>`
                SELECT claim_id,phase,completed_at IS NOT NULL AS completed
                FROM mrnode_control.switch_step_claim
                WHERE installation_id=${this.installationId}::uuid AND operation_id=${challenge.operationId}::uuid
                  AND revision=${challenge.revision}
            `;
            const [previous] = await tx.$queryRaw<Array<{deployment_id:string|null}>>`
                SELECT deployment_id FROM mrnode_control.switch_step_claim
                WHERE installation_id=${this.installationId}::uuid AND operation_id=${challenge.operationId}::uuid
                  AND revision=${challenge.revision - 1} AND completed_at IS NOT NULL
            `;
            if (!claim || claim.claim_id !== claimId || claim.completed || claim.phase !== state.phase ||
                previous?.deployment_id !== challenge.deploymentId) return false;
            const inserted = await tx.$executeRaw`
                INSERT INTO mrnode_control.runtime_launch_claim(claim_id,nonce,deployment_id,database_id)
                VALUES(${claimId}::uuid,${challenge.nonce},${challenge.deploymentId},${challenge.databaseId})
                ON CONFLICT DO NOTHING
            `;
            return inserted === 1;
        });
    }

    /** Read the exact unfinished OPEN claim and the single reserved runtime
     * launch, used only by the independent asynchronous traffic coordinator. */
    async readOpenRuntimeClaim(challenge:RecoveryLaunchChallenge){
        if(challenge.installationId!==this.installationId||!z.uuid().safeParse(challenge.operationId).success||!rev.safeParse(challenge.revision).success)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row?.operation||row.operation.id!==challenge.operationId||row.revision!==challenge.revision||
                !['open-target','open-original'].includes(row.operation.state.phase)||row.operation.state.activeId!==challenge.databaseId||!await this.exactEmergencyRuntimeSecret(tx,row,challenge))return null;
            const state=row.operation.state;
            if(state.phase==='open-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return null;
            const [claim]=await tx.$queryRaw<Array<{claim_id:string;deployment_id:string;traffic:boolean}>>`
                SELECT sc.claim_id::text,lc.deployment_id,tc.claim_id IS NOT NULL AS traffic
                FROM mrnode_control.switch_step_claim sc JOIN mrnode_control.runtime_launch_claim lc ON lc.claim_id=sc.claim_id
                LEFT JOIN mrnode_control.runtime_traffic_claim tc ON tc.claim_id=lc.claim_id
                WHERE sc.installation_id=${this.installationId}::uuid AND sc.operation_id=${challenge.operationId}::uuid
                  AND sc.revision=${challenge.revision} AND sc.phase=${state.phase} AND sc.completed_at IS NULL
                  AND lc.deployment_id=${challenge.deploymentId} AND lc.database_id=${challenge.databaseId} AND lc.nonce=${challenge.nonce}
            `;
            return claim?{claimId:claim.claim_id,operationId:challenge.operationId,state:row.operation.state,
                previousDeploymentId:claim.deployment_id,trafficReserved:claim.traffic}:null;
        });}catch{return null;}
    }

    /** Commit one separate public traffic grant after an exact launch claim.
     * No timeout takeover; a lost permit may already have opened traffic. */
    async reserveRuntimeTraffic(claimId:string,c:RecoveryLaunchChallenge):Promise<boolean>{
        if(!z.uuid().safeParse(claimId).success||!c||c.installationId!==this.installationId||!z.uuid().safeParse(c.operationId).success||
            !rev.safeParse(c.revision).success||!/^[a-f0-9]{64}$/.test(c.nonce)||!/^[a-f0-9]{64}$/.test(c.databaseBinding))return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await this.lock(tx);
            if(!row?.operation||row.operation.id!==c.operationId||row.revision!==c.revision)return false;
            const state=row.operation.state;
            if(!await this.exactEmergencyRuntimeSecret(tx,row,c)||(state.emergencyReleaseId&&!await this.verifyEmergencyAtOpen(tx,row)))return false;
            if(!['open-target','open-original'].includes(state.phase)||state.activeId!==c.databaseId)return false;
            if(state.phase==='open-original'&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return false;
            const inserted=await tx.$executeRaw`
                INSERT INTO mrnode_control.runtime_traffic_claim(claim_id)
                SELECT lc.claim_id FROM mrnode_control.runtime_launch_claim lc
                JOIN mrnode_control.switch_step_claim sc ON sc.claim_id=lc.claim_id
                WHERE lc.claim_id=${claimId}::uuid AND sc.installation_id=${this.installationId}::uuid
                  AND sc.operation_id=${c.operationId}::uuid AND sc.revision=${c.revision} AND sc.phase=${state.phase}
                  AND sc.completed_at IS NULL AND lc.nonce=${c.nonce} AND lc.deployment_id=${c.deploymentId} AND lc.database_id=${c.databaseId}
                ON CONFLICT DO NOTHING
            `;
            return inserted===1;
        });}catch{return false;}
    }

    /** Guarded OPEN completion under the same registry/authority locks. An
     * aborted or uncertain commit leaves the caller closed; never replay. */
    async completeRuntimeOpenClaim(input:{claimId:string;challenge:RecoveryLaunchChallenge;bootstrap:BootstrapRequest;proofIssuedAtMs:number;signal?:AbortSignal}):Promise<SwitchState|null>{
        const {claimId,challenge:c,bootstrap:b,proofIssuedAtMs,signal}=input;
        const fresh=()=>!signal?.aborted&&Number.isSafeInteger(proofIssuedAtMs)&&proofIssuedAtMs<=Date.now()&&Date.now()-proofIssuedAtMs<=15000;
        if(!fresh()||!z.uuid().safeParse(claimId).success||!c||!b||c.installationId!==this.installationId||b.installationId!==this.installationId||
            !z.uuid().safeParse(c.operationId).success||!rev.safeParse(c.revision).success||c.revision<2||!dbId.safeParse(c.databaseId).success||
            !/^dep-[a-z0-9]+$/.test(c.deploymentId)||!/^[a-f0-9]{64}$/.test(c.nonce)||!/^[a-f0-9]{64}$/.test(c.databaseBinding)||
            !/^[a-f0-9]{64}$/.test(b.token)||!/^[a-f0-9]{64}$/.test(b.nonce)||
            !/^srv-[a-z0-9]+$/.test(b.serviceId)||!/^[A-Za-z0-9_-]{1,128}$/.test(b.instanceId)||!/^[a-f0-9]{40}$/.test(b.artifact)||
            (b.operationId!==null&&b.operationId!==c.operationId))return null;
        try{
            const result=await this.control.$transaction(async tx=>{
                if(!fresh())return null;
                const row=await this.lock(tx);
                if(!fresh()||!row?.operation||row.operation.id!==c.operationId||row.revision!==c.revision)return null;
                const state=row.operation.state;
                if((state.phase!=='open-target'&&state.phase!=='open-original')||state.expectedWorkerCount!==0||
                   state.activeId!==c.databaseId||!await this.exactEmergencyRuntimeSecret(tx,row,c)||
                   (state.emergencyReleaseId&&b.authSecretFingerprint!==c.authSecretFingerprint))return null;
                const [exact]=await tx.$queryRaw<Array<{ok:boolean}>>`
                    SELECT EXISTS(
                        SELECT 1 FROM mrnode_control.switch_step_claim s
                        JOIN mrnode_control.runtime_launch_claim l ON l.claim_id=s.claim_id
                        JOIN mrnode_control.runtime_traffic_claim t ON t.claim_id=l.claim_id
                        JOIN mrnode_control.runtime_bootstrap b ON b.installation_id=s.installation_id AND b.operation_id=s.operation_id
                        JOIN mrnode_control.switch_step_claim a ON a.claim_id=b.claim_id
                        JOIN mrnode_control.switch_step_claim v ON v.installation_id=s.installation_id AND v.operation_id=s.operation_id AND v.revision=s.revision-1
                        WHERE s.installation_id=${this.installationId}::uuid AND s.operation_id=${c.operationId}::uuid
                          AND s.revision=${c.revision} AND s.claim_id=${claimId}::uuid AND s.phase=${state.phase} AND s.completed_at IS NULL
                          AND l.nonce=${c.nonce} AND l.deployment_id=${c.deploymentId} AND l.database_id=${c.databaseId}
                          AND b.token_digest=${createHash('sha256').update(b.token,'utf8').digest('hex')}
                          AND b.nonce=${b.nonce} AND b.instance_id=${b.instanceId} AND b.service_id=${b.serviceId}
                          AND b.expected_artifact=${b.artifact} AND b.target_id=${c.databaseId} AND b.deployment_id=${c.deploymentId}
                          AND b.bound_at IS NOT NULL AND b.expires_at>clock_timestamp()
                          AND a.installation_id=s.installation_id AND a.operation_id=s.operation_id AND a.revision=s.revision-2 AND a.completed_at IS NOT NULL
                          AND v.deployment_id=${c.deploymentId} AND v.completed_at IS NOT NULL
                    ) AS ok`;
                if(!fresh()||exact?.ok!==true||!await this.verifyOpeningAuthorizationLocked(tx,row,c.operationId,state.phase)||!fresh())return null;
                const [stillBound]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM mrnode_control.runtime_bootstrap b
                    WHERE b.installation_id=${this.installationId}::uuid AND b.operation_id=${c.operationId}::uuid
                      AND b.token_digest=${createHash('sha256').update(b.token,'utf8').digest('hex')} AND b.nonce=${b.nonce}
                      AND b.instance_id=${b.instanceId} AND b.bound_at IS NOT NULL AND b.expires_at>clock_timestamp()) AS ok`;
                if(stillBound?.ok!==true||!fresh())return null;
                const next=await this.applyObservation(tx,row,c.operationId,{revision:c.revision,type:'writes-enabled',observedDatabaseId:c.databaseId,workerCount:0});
                if(!next)return null;
                if(!fresh())throw new Error('Guarded confirmation canceled');
                const changed=await tx.$executeRaw`UPDATE mrnode_control.switch_step_claim SET completed_at=clock_timestamp(),deployment_id=${c.deploymentId}
                    WHERE installation_id=${this.installationId}::uuid AND claim_id=${claimId}::uuid AND completed_at IS NULL`;
                if(changed!==1||!fresh())throw new Error('Guarded confirmation unavailable');
                return next;
            });
            return fresh()?result:null;
        }catch{return null;}
    }

    /** Record only the exact completed claim, atomically with the registry/audit.
     * A lost response or invalid receipt cannot restart an external phase. */
    async completeClaimedSwitchStep(operationId: string, claimId: string,
        event: DeploymentObservation, deploymentId: string | null): Promise<SwitchState | null> {
        if (!z.uuid().safeParse(operationId).success || !z.uuid().safeParse(claimId).success ||
            !eventSchema.safeParse(event).success ||
            (deploymentId !== null && !z.string().min(1).max(200).safeParse(deploymentId).success)) return null;
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row?.operation || row.operation.id !== operationId || row.revision !== event.revision) return null;
            const [claim] = await tx.$queryRaw<Array<{ claim_id: string; phase: string; completed: boolean }>>`
                SELECT claim_id,phase,completed_at IS NOT NULL AS completed
                FROM mrnode_control.switch_step_claim
                WHERE installation_id=${this.installationId}::uuid AND operation_id=${operationId}::uuid AND revision=${event.revision}
            `;
            if (!claim || claim.claim_id !== claimId || claim.phase !== row.operation.state.phase || claim.completed) return null;
            if(event.type==='writes-enabled'&&row.operation.state.expectedWorkerCount===0)return null; // guarded OPEN uses completeRuntimeOpenClaim
            if(isRollbackPhase(row.operation.state.phase)&&!await hasOrdinaryRollbackApproval(tx,this.installationId,row))return null;
            if(row.operation.state.emergencyReleaseId&&event.type==='writes-enabled'){
                if(!await this.verifyEmergencyAtOpen(tx,row))return null;
                const [traffic]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT EXISTS(SELECT 1 FROM mrnode_control.runtime_launch_claim l JOIN mrnode_control.runtime_traffic_claim t ON t.claim_id=l.claim_id
                    WHERE l.claim_id=${claimId}::uuid AND l.database_id=${row.operation.state.targetId} AND l.deployment_id=${deploymentId}) AS ok`;
                if(traffic?.ok!==true)return null;
            }
            const next = await this.applyObservation(tx, row, operationId, event);
            if (!next) return null;
            const changed = await tx.$executeRaw`
                UPDATE mrnode_control.switch_step_claim SET completed_at=clock_timestamp(),deployment_id=${deploymentId}
                WHERE installation_id=${this.installationId}::uuid AND claim_id=${claimId}::uuid AND completed_at IS NULL
            `;
            if (changed !== 1) throw new Error('Switch claim unavailable');
            return next;
        });
    }

    /** Legacy isolated rehearsal only; the independent operator uses claims. */
    async recordObservation(operationId: string, event: DeploymentObservation): Promise<SwitchState | null> {
        if (!z.uuid().safeParse(operationId).success || !eventSchema.safeParse(event).success) return null;
        return this.control.$transaction(async tx => {
            const row = await this.lock(tx);
            if (!row?.operation || row.operation.id !== operationId || row.operation.state.emergencyReleaseId) return null;
            if(event.type==='writes-enabled'&&row.operation.state.expectedWorkerCount===0)return null;
            const claimed = await tx.$queryRaw<Array<{ exists: boolean }>>`
                SELECT EXISTS(SELECT 1 FROM mrnode_control.switch_step_claim
                    WHERE installation_id=${this.installationId}::uuid AND operation_id=${operationId}::uuid) AS exists
            `;
            if (claimed[0]?.exists !== false) return null;
            return this.applyObservation(tx, row, operationId, event);
        });
    }

    private async applyObservation(tx: Prisma.TransactionClient, row: RegistryView, operationId: string, event: DeploymentObservation) {
        if (!row.operation || row.operation.id !== operationId) return null;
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
        } : next.phase==='rolled-back'?{
            ...row.catalog,revision:next.revision,entries:row.catalog.entries.map(entry=>entry.id===next.originalId?
                {...entry,revision:next.revision}:entry),
        }:row.catalog;
        if(done&&next.emergencyReleaseId){
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${this.installationId}::text,31991::bigint))) AS recovery_lease`;
            await tx.$executeRaw`UPDATE mrnode_control.recovery_authority SET complete=false,coverage_mask=0,coverage_version=NULL WHERE installation_id=${this.installationId}::uuid`;
            const [e]=await tx.$queryRaw<Array<{restore_id:string}>>`UPDATE mrnode_control.emergency_release SET completed_at=clock_timestamp()
                WHERE installation_id=${this.installationId}::uuid AND release_id=${next.emergencyReleaseId}::uuid AND started_at IS NOT NULL AND completed_at IS NULL RETURNING restore_id::text`;
            if(!e)throw new Error('Emergency completion unavailable');
            const promoted=await tx.$executeRaw`UPDATE mrnode_control.restore_request SET emergency_promoted_at=clock_timestamp()
                WHERE installation_id=${this.installationId}::uuid AND restore_id=${e.restore_id}::uuid AND emergency_verified_at IS NOT NULL AND emergency_promoted_at IS NULL`;
            if(promoted!==1)throw new Error('Emergency completion unavailable');
        }
        await this.write(tx, row, catalog, operationId, next, release);
        return next;
    }
}
