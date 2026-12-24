import 'server-only';
import {createHash} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import type {RestoreReservation} from './restore-request';
import {lockBackupRegistryView} from './control-registry';
import {isRecoveryProviderResource} from './provider-resource-id.mjs';

const uuid=z.string().uuid(),rev=z.number().int().min(0).max(2147483647);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const identifier=z.string().min(1).max(128);
const exact=z.object({installationId:uuid,restoreId:uuid,receiptId:uuid,catalogRevision:rev,
    sourceEntryId:identifier,targetEntryId:identifier,ciphertextSha256:digest,
    targetDatabase:z.string().regex(/^mrnode_restore_[a-f0-9]{16}$/),
    targetRole:z.string().regex(/^mrnode_restore_role_[a-f0-9]{16}$/)}).strict();
const common=z.object({observationId:uuid,checkedAtMs:z.number().int().positive(),
    reservation:exact,operatorQuiescent:z.literal(true),providerOperationsTerminal:z.literal(true),
    noRuntimeAccess:z.literal(true),noSessions:z.literal(true)});
const unpublished=common.extend({noPlanPublished:z.literal(true),noCredentialIssued:z.literal(true),noRestoreStarted:z.literal(true)});
const proofSchema=z.discriminatedUnion('kind',[
    unpublished.extend({kind:z.literal('unclaimed'),targetResource:z.null()}).strict(),
    unpublished.extend({kind:z.literal('target-absent'),targetResource:z.null()}).strict(),
    unpublished.extend({kind:z.literal('empty-quarantined'),targetResource:z.string().refine(isRecoveryProviderResource),
        emptySchema:z.literal(true),targetPhysicallySeparate:z.literal(true),restoreRoleClosed:z.literal(true)}).strict(),
    common.extend({kind:z.literal('issued-quarantined'),targetResource:z.string().refine(isRecoveryProviderResource),
        targetPhysicallySeparate:z.literal(true),restoreRoleClosed:z.literal(true),runtimeRoleClosed:z.literal(true),
        dataPreserved:z.literal(true),workersStopped:z.literal(true),noRegistryEntry:z.literal(true),noActivation:z.literal(true),
        planExpired:z.literal(true),outcome:z.enum(['restored-access-mismatch','restore-failed-closed'])}).strict(),
]);
export type RestoreAbandonmentObservation=z.infer<typeof proofSchema>;

/** Independent operator only. This is NOT a browser contract and never performs
 * provider create/delete/retry or opens a role. For a claimed attempt, an
 * independent operator must stop provisioning, prove all provider effects
 * terminal and verify the exact target absent or empty and fenced. A timeout,
 * expiry or missing logs is not evidence. An issued plan may be retired ONLY
 * after actual expiry and a terminal, positively verified failure or access
 * mismatch: exact retained target fenced, no sessions/activation or registry
 * entry, no dropping data and no emergency claim. It stays unregistered. */
export class PostgresRestoreAbandonment {
    private readonly installationId:string;
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,installationId:string){
        this.installationId=uuid.parse(installationId);
    }
    async abandon(input:{owner:CatalogOwner;reservation:RestoreReservation;
        confirmationRestoreId:string;authorizedOwner:boolean;reauthenticated:boolean;
        observation:RestoreAbandonmentObservation}):Promise<boolean>{
        const {owner,reservation:r}=input;
        const parsed=exact.safeParse(r),checked=proofSchema.safeParse(input.observation);
        if(input.authorizedOwner!==true||input.reauthenticated!==true||!parsed.success||!checked.success||
            !identifier.safeParse(owner.id).success||!rev.safeParse(owner.sessionVersion).success||
            r.installationId!==this.installationId||r.restoreId!==input.confirmationRestoreId)return false;
        const p=checked.data,now=Date.now(),suffix=r.restoreId.replace(/-/g,'').toLowerCase().slice(0,16);
        if(p.checkedAtMs>now||now-p.checkedAtMs>60000||r.sourceEntryId===r.targetEntryId||
            r.targetEntryId!=='restore-'+r.restoreId||r.targetDatabase!=='mrnode_restore_'+suffix||
            r.targetRole!=='mrnode_restore_role_'+suffix||
            Object.entries(parsed.data).some(([k,v])=>p.reservation[k as keyof RestoreReservation]!==v))return false;
        // Canonical parsed properties only, not arbitrary browser strings, raw
        // provider response, credentials or SQL. The proof is a separate audit fact.
        const fingerprint=createHash('sha256').update('MRNODE_RESTORE_ABANDONMENT_V1\0'+JSON.stringify(p)).digest('hex');
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==r.catalogRevision||row.catalog.revision!==row.revision||
                row.catalog.activeDatabaseId!==r.sourceEntryId||row.catalog.entries.some(e=>e.id===r.targetEntryId))return false;
            const observedAt=new Date(p.checkedAtMs);
            const changed=await tx.$executeRaw`UPDATE mrnode_control.restore_request
                SET abandoned_at=clock_timestamp(),abandoned_by=${owner.id},abandonment_session_version=${owner.sessionVersion},
                    abandonment_kind=${p.kind},abandonment_reason=${p.kind==='issued-quarantined'?p.outcome:p.kind},abandonment_observation_id=${p.observationId}::uuid,
                    abandonment_checked_at=${observedAt},abandonment_digest=${fingerprint},abandonment_target_resource=${p.targetResource}
                WHERE installation_id=${this.installationId}::uuid AND restore_id=${r.restoreId}::uuid
                  AND receipt_id=${r.receiptId}::uuid AND catalog_revision=${r.catalogRevision}
                  AND source_entry_id=${r.sourceEntryId} AND target_entry_id=${r.targetEntryId}
                  AND owner_id=${owner.id} AND session_version=${owner.sessionVersion} AND ciphertext_sha256=${r.ciphertextSha256}
                  AND abandoned_at IS NULL AND completed_at IS NULL
                  AND emergency_claim_id IS NULL AND emergency_promoted_at IS NULL
                  AND reserved_at<=${observedAt} AND ${observedAt}<=clock_timestamp()
                  AND ${observedAt}>clock_timestamp()-interval '60 seconds'
                  AND ((${p.kind}='unclaimed' AND plan_issued_at IS NULL AND provision_started_at IS NULL)
                    OR (${p.kind} IN ('target-absent','empty-quarantined') AND plan_issued_at IS NULL AND provision_started_at IS NOT NULL AND provision_started_at<=${observedAt})
                    OR (${p.kind}='issued-quarantined' AND plan_issued_at IS NOT NULL AND plan_expires_at<=${observedAt}
                        AND target_resource=${p.targetResource} AND target_database=${r.targetDatabase}))`;
            return changed===1;
        });}catch{return false;}
    }
}
