import 'server-only';
import {createHash,randomUUID} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import {isRecoveryProviderResource} from './provider-resource-id.mjs';
import {lockBackupRegistryView} from './control-registry';
import type {OwnerRecoveryChallenge} from './offline-owner-recovery';
const uuid=z.string().uuid(),rev=z.number().int().min(0).max(2147483647),hash=z.string().regex(/^[a-f0-9]{64}$/);
const resource=z.string().refine(isRecoveryProviderResource);
const scopeSchema=z.object({installationId:uuid,claimId:uuid,challengeId:uuid,restoreId:uuid,receiptId:uuid,
    catalogRevision:rev,sourceEntryId:z.string().min(1).max(128),targetEntryId:z.string().min(1).max(128),
    targetResource:resource,targetDatabase:z.string().regex(/^mrnode_restore_[a-f0-9]{16}$/),
    restoreRole:z.string().regex(/^mrnode_restore_role_[a-f0-9]{16}$/),ciphertextSha256:hash,keyGeneration:rev.positive(),ownerFingerprint:hash}).strict();
export type EmergencyQuarantineClaim=z.infer<typeof scopeSchema>;
const counts=z.object({accounts:rev,companies:rev,memberships:rev,declarations:rev,comments:rev}).strict();
const evidenceSchema=z.object({claimId:uuid,restoreId:uuid,checkedAtMs:z.number().int().positive(),identityDigest:hash,
    records:counts,allAccessClosed:z.literal(true),oldCredentialsRevoked:z.literal(true),workersBlocked:z.literal(true),requiresReapproval:z.literal(true)}).strict();
export type EmergencyQuarantineEvidence=z.infer<typeof evidenceSchema>;
export function emergencyClaimScope(value:unknown):EmergencyQuarantineClaim|null{
    const p=scopeSchema.safeParse(value);if(!p.success)return null;
    const s=p.data,suffix=s.restoreId.replace(/-/g,'').toLowerCase().slice(0,16);
    return s.targetEntryId==='restore-'+s.restoreId&&s.sourceEntryId!==s.targetEntryId&&
        s.targetDatabase==='mrnode_restore_'+suffix&&s.restoreRole==='mrnode_restore_role_'+suffix?s:null;
}
export function quarantineIdentityDigest(claim:EmergencyQuarantineClaim,physicalSystemId:string,runtimeRole:string){
    return createHash('sha256').update(JSON.stringify(['MRNODE_EMERGENCY_QUARANTINE_V1',claim.installationId,claim.claimId,
        claim.restoreId,claim.receiptId,claim.catalogRevision,claim.sourceEntryId,claim.targetEntryId,claim.targetResource,
        claim.targetDatabase,claim.restoreRole,claim.ciphertextSha256,claim.keyGeneration,claim.ownerFingerprint,physicalSystemId,runtimeRole])).digest('hex');
}
/** Independent operator transaction. No database activation, no catalog entry,
 * no authorization inferred from restored data. A consumed offline-owner
 * challenge is bound to one already provisioned restore receipt. */
export class PostgresEmergencyQuarantine {
    private readonly installationId:string;
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,installationId:string){this.installationId=uuid.parse(installationId);}
    async claim(challenge:OwnerRecoveryChallenge):Promise<EmergencyQuarantineClaim|null>{
        if(challenge.purpose!=='quarantine-isolated'||challenge.installationId!==this.installationId||!uuid.safeParse(challenge.receiptId).success||
            !uuid.safeParse(challenge.challengeId).success||!rev.safeParse(challenge.catalogRevision).success||!rev.safeParse(challenge.keyGeneration).success||
            challenge.keyGeneration<=0||challenge.expiresAt<=Date.now())return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==challenge.catalogRevision||row.catalog.revision!==row.revision)return null;
            const [proof]=await tx.$queryRaw<Array<{key_fingerprint:string}>>`
                SELECT i.key_fingerprint FROM mrnode_control.owner_recovery_identity i
                JOIN mrnode_control.owner_recovery_challenge c ON c.installation_id=i.installation_id AND c.key_generation=i.generation
                WHERE i.installation_id=${this.installationId}::uuid AND i.active AND i.generation=${challenge.keyGeneration}
                  AND c.challenge_id=${challenge.challengeId}::uuid AND c.catalog_revision=${row.revision} AND c.purpose='quarantine-isolated'
                  AND c.receipt_id=${challenge.receiptId}::uuid AND c.nonce=${challenge.nonce} AND c.consumed_at IS NOT NULL
                  AND c.expires_at>clock_timestamp()`;
            if(!proof||!hash.safeParse(proof.key_fingerprint).success)return null;
            const [r]=await tx.$queryRaw<Array<{restore_id:string;source_entry_id:string;target_entry_id:string;target_resource:string;target_database:string;ciphertext_sha256:string}>>`
                SELECT restore_id::text,source_entry_id,target_entry_id,target_resource,target_database,ciphertext_sha256
                FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid AND receipt_id=${challenge.receiptId}::uuid
                  AND catalog_revision=${row.revision} AND source_entry_id=${row.catalog.activeDatabaseId}
                  AND owner_id=${'offline:'+proof.key_fingerprint} AND session_version=${challenge.keyGeneration}
                  AND plan_issued_at IS NOT NULL AND completed_at IS NULL AND emergency_claim_id IS NULL AND abandoned_at IS NULL`;
            if(!r||row.catalog.entries.some(e=>e.id===r.target_entry_id))return null;
            const claim=emergencyClaimScope({installationId:this.installationId,claimId:randomUUID(),challengeId:challenge.challengeId,
                restoreId:r.restore_id,receiptId:challenge.receiptId,catalogRevision:row.revision,sourceEntryId:r.source_entry_id,
                targetEntryId:r.target_entry_id,targetResource:r.target_resource,targetDatabase:r.target_database,
                restoreRole:'mrnode_restore_role_'+r.restore_id.replace(/-/g,'').slice(0,16),ciphertextSha256:r.ciphertext_sha256,
                keyGeneration:challenge.keyGeneration,ownerFingerprint:proof.key_fingerprint});
            if(!claim)return null;
            const changed=await tx.$executeRaw`UPDATE mrnode_control.restore_request SET emergency_claim_id=${claim.claimId}::uuid,
                emergency_challenge_id=${claim.challengeId}::uuid,emergency_started_at=clock_timestamp()
                WHERE restore_id=${claim.restoreId}::uuid AND installation_id=${this.installationId}::uuid AND emergency_claim_id IS NULL AND completed_at IS NULL AND abandoned_at IS NULL`;
            return changed===1?claim:null;
        });}catch{return null;}
    }
    /** Read-only, after a signed inspect challenge. No credentials, provider IDs
     * or client details. Claimed-but-unconfirmed needs reconciliation. */
    async status(){
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);if(!row)return null;
            const entries=await tx.$queryRaw<Array<{restore_id:string;receipt_id:string;emergency_verified_at:Date|null;emergency_evidence:unknown}>>`
                SELECT restore_id::text,receipt_id::text,emergency_verified_at,emergency_evidence FROM mrnode_control.restore_request
                WHERE installation_id=${this.installationId}::uuid AND emergency_claim_id IS NOT NULL AND completed_at IS NULL AND emergency_promoted_at IS NULL`;
            if(entries.length!==1)return null;
            const e=entries[0],proof=evidenceSchema.safeParse(e.emergency_evidence);
            return {restoreId:e.restore_id,receiptId:e.receipt_id,state:e.emergency_verified_at&&proof.success?'awaiting-reapproval' as const:'reconciliation-required' as const,
                ...(e.emergency_verified_at&&proof.success?{records:proof.data.records}:{}),activeConnectionChanged:false as const};
        });}catch{return null;}
    }
    /** Positive independent target observation only. Lost/ambiguous effect is
     * not automatically repeated. The restore remains pending and cannot use
     * the ordinary verified-candidate registration or switching route. */
    async markQuarantined(claim:EmergencyQuarantineClaim,evidence:EmergencyQuarantineEvidence):Promise<boolean>{
        const c=emergencyClaimScope(claim),e=evidenceSchema.safeParse(evidence),now=Date.now();
        if(!c||c.installationId!==this.installationId||!e.success||e.data.claimId!==c.claimId||e.data.restoreId!==c.restoreId||
            e.data.checkedAtMs>now||now-e.data.checkedAtMs>60000)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==c.catalogRevision||row.catalog.activeDatabaseId!==c.sourceEntryId||row.catalog.entries.some(x=>x.id===c.targetEntryId))return false;
            const [owner]=await tx.$queryRaw<Array<{active:boolean}>>`SELECT active FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid
                AND generation=${c.keyGeneration} AND key_fingerprint=${c.ownerFingerprint}`;
            if(owner?.active!==true)return false;
            const changed=await tx.$executeRaw`UPDATE mrnode_control.restore_request SET emergency_verified_at=clock_timestamp(),emergency_evidence=${JSON.stringify(e.data)}::jsonb
                WHERE installation_id=${this.installationId}::uuid AND restore_id=${c.restoreId}::uuid AND receipt_id=${c.receiptId}::uuid
                 AND catalog_revision=${c.catalogRevision} AND source_entry_id=${c.sourceEntryId} AND target_entry_id=${c.targetEntryId}
                 AND target_resource=${c.targetResource} AND target_database=${c.targetDatabase} AND ciphertext_sha256=${c.ciphertextSha256}
                 AND emergency_claim_id=${c.claimId}::uuid AND emergency_challenge_id=${c.challengeId}::uuid
                 AND emergency_started_at<=${new Date(e.data.checkedAtMs)} AND emergency_verified_at IS NULL AND completed_at IS NULL`;
            return changed===1;
        });}catch{return false;}
    }
}
