import 'server-only';
import {createHash,createPublicKey,type KeyObject} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
import {lockBackupRegistryView} from './control-registry';
import {emergencyClaimScope,type EmergencyQuarantineClaim} from './emergency-quarantine-registry';
import {readEmergencyReapproval,verifyReapprovalSignature,reapprovalDigest,verifyIndependentReapprovalEvidence,type EmergencyReapprovalDecision,type SignedIndependentReapprovalEvidence} from './emergency-reapproval-policy';
export type EmergencyReapprovalClaim={decision:EmergencyReapprovalDecision;decisionDigest:string;quarantine:EmergencyQuarantineClaim;registeredOwnerId:string};
type Owner={owner_id:string;key_fingerprint:string;public_key:string;generation:number;active:boolean};
export type VerifiedEmergencyReapproval={decision:EmergencyReapprovalDecision;decisionDigest:string;targetEvidenceDigest:string};
export type EmergencyReapprovalSnapshot={quarantine:EmergencyQuarantineClaim;registeredOwnerId:string;quarantineDigest:string;approvals:VerifiedEmergencyReapproval[];approvalDigest:string};
export function emergencyApprovalDigest(approvals:VerifiedEmergencyReapproval[]){
    return createHash('sha256').update(JSON.stringify(['MRNODE_EMERGENCY_APPROVED_SET_V1',approvals.map(a=>[a.decision.decisionId,a.decisionDigest,a.targetEvidenceDigest]).sort((a,b)=>a[0].localeCompare(b[0]))])).digest('hex');
}
type Restored={source_entry_id:string;target_entry_id:string;target_resource:string;target_database:string;ciphertext_sha256:string;emergency_challenge_id:string;emergency_evidence:{identityDigest?:string}};
/** Independent control DB; must have only narrowly scoped reapproval permissions.
 * Signed approvals never update the catalog or authorize runtime traffic. */
export class PostgresEmergencyReapproval {
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,private readonly installationId:string,private readonly evidencePublicKey:KeyObject|string){}
    async claim(raw:unknown,signature:unknown,evidence:SignedIndependentReapprovalEvidence):Promise<EmergencyReapprovalClaim|null>{
        const d=readEmergencyReapproval(raw);
        if(!d||d.installationId!==this.installationId)return null;
        const independent=verifyIndependentReapprovalEvidence(d,evidence,this.evidencePublicKey);if(!independent)return null;
        try{return await this.control.$transaction(async tx=>{
            const v=await lockBackupRegistryView(tx,this.installationId);if(!v||v.operation||v.revision!==d.catalogRevision)return null;
            const [owner]=await tx.$queryRaw<Owner[]>`SELECT owner_id,key_fingerprint,public_key,generation,active FROM mrnode_control.owner_recovery_identity
                WHERE installation_id=${this.installationId}::uuid`;
            if(!owner?.active||owner.key_fingerprint===independent.fingerprint||owner.generation!==d.keyGeneration||!verifyReapprovalSignature(d,signature,owner.public_key,owner.key_fingerprint))return null;
            if(d.kind!=='company-access'&&((d.kind==='owner-account')!==(d.accountId===owner.owner_id)))return null;
            const [r]=await tx.$queryRaw<Restored[]>`SELECT source_entry_id,target_entry_id,target_resource,target_database,ciphertext_sha256,emergency_challenge_id::text,emergency_evidence
                FROM mrnode_control.restore_request WHERE installation_id=${d.installationId}::uuid AND restore_id=${d.restoreId}::uuid AND receipt_id=${d.receiptId}::uuid
                AND emergency_claim_id=${d.claimId}::uuid AND catalog_revision=${d.catalogRevision} AND owner_id=${'offline:'+owner.key_fingerprint}
                AND session_version=${d.keyGeneration} AND emergency_verified_at IS NOT NULL AND completed_at IS NULL`;
            if(!r||r.emergency_evidence.identityDigest!==d.quarantineDigest||r.source_entry_id!==v.catalog.activeDatabaseId||v.catalog.entries.some(e=>e.id===r.target_entry_id))return null;
            const q=emergencyClaimScope({installationId:d.installationId,claimId:d.claimId,challengeId:r.emergency_challenge_id,restoreId:d.restoreId,receiptId:d.receiptId,
                catalogRevision:d.catalogRevision,sourceEntryId:r.source_entry_id,targetEntryId:r.target_entry_id,targetResource:r.target_resource,targetDatabase:r.target_database,
                restoreRole:'mrnode_restore_role_'+d.restoreId.replace(/-/g,'').slice(0,16),ciphertextSha256:r.ciphertext_sha256,keyGeneration:d.keyGeneration,ownerFingerprint:owner.key_fingerprint});
            if(!q)return null;
            if(d.kind==='company-access'){
                const [prior]=await tx.$queryRaw<Array<{decision_id:string}>>`SELECT decision_id::text FROM mrnode_control.emergency_reapproval
                    WHERE installation_id=${d.installationId}::uuid AND restore_id=${d.restoreId}::uuid AND claim_id=${d.claimId}::uuid
                    AND decision_id=${d.accountApprovalId}::uuid AND account_id=${d.accountId} AND company_id IS NULL AND verified_at IS NOT NULL`;
                if(!prior)return null;
            }
            const [release]=await tx.$queryRaw<Array<{reserved:boolean}>>`SELECT EXISTS(SELECT 1 FROM mrnode_control.emergency_release
                WHERE installation_id=${d.installationId}::uuid AND restore_id=${d.restoreId}::uuid AND claim_id=${d.claimId}::uuid) AS reserved`;
            if(release?.reserved!==false)return null;
            const digest=reapprovalDigest(d);
            const changed=await tx.$executeRaw`INSERT INTO mrnode_control.emergency_reapproval(decision_id,installation_id,restore_id,claim_id,decision_digest,decision,verification_key_fingerprint,verification_receipt_digest,approval_kind,account_id,company_id)
                VALUES(${d.decisionId}::uuid,${d.installationId}::uuid,${d.restoreId}::uuid,${d.claimId}::uuid,${digest},${JSON.stringify(d)}::jsonb,${independent.fingerprint},${independent.receiptDigest},${d.kind},${d.accountId},${d.kind==='company-access'?d.companyId:null})
                ON CONFLICT DO NOTHING`;
            return changed===1?{decision:d,decisionDigest:digest,quarantine:q,registeredOwnerId:owner.owner_id}:null;
        });}catch{return null;}
    }
    /** Read-only complete approval ledger, while the candidate is still not
     * in the normal catalog. Any pending decision or owner key change blocks
     * readiness. The target independently checks each commitment and marker. */
    async verifiedSnapshot(restoreId:string,claimId:string,operationId?:string):Promise<EmergencyReapprovalSnapshot|null>{
        try{return await this.control.$transaction(async tx=>{
            const v=await lockBackupRegistryView(tx,this.installationId);
            if(!v)return null;
            let revision=v.revision;
            if(operationId!==undefined){
                if(!v.operation||v.operation.id!==operationId||v.operation.state.emergencyReleaseId!==operationId||
                    !['verify-target','open-target'].includes(v.operation.state.phase))return null;
                const [release]=await tx.$queryRaw<Array<{catalog_revision:number;approval_digest:string}>>`SELECT catalog_revision,approval_digest FROM mrnode_control.emergency_release
                    WHERE release_id=${operationId}::uuid AND installation_id=${this.installationId}::uuid AND restore_id=${restoreId}::uuid AND claim_id=${claimId}::uuid AND started_at IS NOT NULL AND completed_at IS NULL`;
                if(!release)return null;
                revision=release.catalog_revision;
            }else if(v.operation||v.revision!==v.catalog.revision)return null;
            const [owner]=await tx.$queryRaw<Owner[]>`SELECT owner_id,key_fingerprint,public_key,generation,active FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid`;
            if(!owner?.active||ownerRecoveryKeyFingerprint(createPublicKey(owner.public_key))!==owner.key_fingerprint)return null;
            const verifierFingerprint=ownerRecoveryKeyFingerprint(typeof this.evidencePublicKey==='string'?createPublicKey(this.evidencePublicKey):this.evidencePublicKey);
            if(verifierFingerprint===owner.key_fingerprint)return null;
            const [r]=await tx.$queryRaw<Array<Restored&{receipt_id:string}>>`SELECT receipt_id::text,source_entry_id,target_entry_id,target_resource,target_database,ciphertext_sha256,emergency_challenge_id::text,emergency_evidence
                FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid AND restore_id=${restoreId}::uuid AND emergency_claim_id=${claimId}::uuid
                AND catalog_revision=${revision} AND owner_id=${'offline:'+owner.key_fingerprint} AND session_version=${owner.generation}
                AND emergency_verified_at IS NOT NULL AND completed_at IS NULL AND emergency_promoted_at IS NULL`;
            if(!r||!r.emergency_evidence.identityDigest||r.source_entry_id!==v.catalog.activeDatabaseId||
                (operationId?v.operation?.state.targetId!==r.target_entry_id||!v.catalog.entries.some(e=>e.id===r.target_entry_id&&e.state==='restored'):v.catalog.entries.some(e=>e.id===r.target_entry_id)))return null;
            const q=emergencyClaimScope({installationId:this.installationId,claimId,challengeId:r.emergency_challenge_id,restoreId,receiptId:r.receipt_id,catalogRevision:revision,
                sourceEntryId:r.source_entry_id,targetEntryId:r.target_entry_id,targetResource:r.target_resource,targetDatabase:r.target_database,restoreRole:'mrnode_restore_role_'+restoreId.replace(/-/g,'').slice(0,16),
                ciphertextSha256:r.ciphertext_sha256,keyGeneration:owner.generation,ownerFingerprint:owner.key_fingerprint});
            if(!q)return null;
            const rows=await tx.$queryRaw<Array<{decision:unknown;decision_digest:string;target_evidence_digest:string|null;verified_at:Date|null;verification_key_fingerprint:string}>>`
                SELECT decision,decision_digest,target_evidence_digest,verified_at,verification_key_fingerprint FROM mrnode_control.emergency_reapproval
                WHERE installation_id=${this.installationId}::uuid AND restore_id=${restoreId}::uuid AND claim_id=${claimId}::uuid ORDER BY started_at`;
            const approvals:VerifiedEmergencyReapproval[]=[];
            for(const row of rows){
                const d=readEmergencyReapproval(row.decision);
                if(!d||d.installationId!==q.installationId||d.claimId!==q.claimId||d.restoreId!==q.restoreId||d.receiptId!==q.receiptId||d.catalogRevision!==q.catalogRevision||
                    d.keyGeneration!==q.keyGeneration||d.quarantineDigest!==r.emergency_evidence.identityDigest||reapprovalDigest(d)!==row.decision_digest||
                    row.verification_key_fingerprint!==verifierFingerprint||!row.verified_at||!row.target_evidence_digest||!/^[a-f0-9]{64}$/.test(row.target_evidence_digest))return null;
                approvals.push({decision:d,decisionDigest:row.decision_digest,targetEvidenceDigest:row.target_evidence_digest});
            }
            // Must regain the separate registered system owner, not an arbitrary
            // historical administrator. Each grant has a prior account approval.
            if(approvals.filter(x=>x.decision.kind==='owner-account'&&x.decision.accountId===owner.owner_id).length!==1)return null;
            for(const {decision:d} of approvals)if(d.kind==='company-access'&&!approvals.some(a=>a.decision.kind!=='company-access'&&a.decision.accountId===d.accountId&&a.decision.decisionId===d.accountApprovalId))return null;
            const approvalDigest=emergencyApprovalDigest(approvals);
            if(operationId){
                const [release]=await tx.$queryRaw<Array<{approval_digest:string}>>`SELECT approval_digest FROM mrnode_control.emergency_release WHERE release_id=${operationId}::uuid`;
                if(release?.approval_digest!==approvalDigest)return null;
            }
            return {quarantine:q,registeredOwnerId:owner.owner_id,quarantineDigest:r.emergency_evidence.identityDigest,approvals,approvalDigest};
        });}catch{return null;}
    }
    async markVerified(c:EmergencyReapprovalClaim,proof:{decisionId:string;decisionDigest:string;targetEvidenceDigest:string;checkedAtMs:number}){
        const d=readEmergencyReapproval(c.decision),now=Date.now();
        if(!d||d.installationId!==this.installationId||c.decisionDigest!==reapprovalDigest(d)||proof.decisionId!==d.decisionId||proof.decisionDigest!==c.decisionDigest||
            !/^[a-f0-9]{64}$/.test(proof.targetEvidenceDigest)||!Number.isSafeInteger(proof.checkedAtMs)||proof.checkedAtMs>now||now-proof.checkedAtMs>60000)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);if(!row||row.operation||row.revision!==d.catalogRevision||row.catalog.activeDatabaseId!==c.quarantine.sourceEntryId)return false;
            const [owner]=await tx.$queryRaw<Owner[]>`SELECT owner_id,key_fingerprint,public_key,generation,active FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid`;
            if(!owner?.active||owner.generation!==d.keyGeneration||owner.key_fingerprint!==c.quarantine.ownerFingerprint||owner.owner_id!==c.registeredOwnerId)return false;
            const changed=await tx.$executeRaw`UPDATE mrnode_control.emergency_reapproval SET verified_at=clock_timestamp(),target_evidence_digest=${proof.targetEvidenceDigest}
                WHERE decision_id=${d.decisionId}::uuid AND installation_id=${d.installationId}::uuid AND restore_id=${d.restoreId}::uuid AND claim_id=${d.claimId}::uuid
                AND decision_digest=${c.decisionDigest} AND verified_at IS NULL AND started_at<=${new Date(proof.checkedAtMs)}`;
            return changed===1;
        });}catch{return false;}
    }
}
