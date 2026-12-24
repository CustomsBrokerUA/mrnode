import 'server-only';
import {createHash,createPublicKey,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import {isRecoveryProviderResource,distinctRecoveryProviderResources} from './provider-resource-id.mjs';
import type {PrismaClient} from '@prisma/client';
import {lockBackupRegistryView} from './control-registry';
import {ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
import {emergencyApprovalDigest,type EmergencyReapprovalSnapshot} from './emergency-reapproval-registry';
import {readEmergencyReapproval,reapprovalDigest} from './emergency-reapproval-policy';
import {canonicalEmergencyRelease,canonicalEmergencyProviderRelease} from './emergency-release-canonical.mjs';
const uuid=z.uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/),rev=z.number().int().min(0).max(2147483647);
const resource=z.string().refine(isRecoveryProviderResource);
const entryId=z.string().regex(/^[a-zA-Z0-9_/-]{1,128}$/);
const releaseSchema=z.object({installationId:uuid,releaseId:uuid,restoreId:uuid,claimId:uuid,receiptId:uuid,catalogRevision:rev,keyGeneration:rev.positive(),
    approvalDigest:hash,quarantineDigest:hash,sourceEntryId:entryId,targetEntryId:entryId,sourceResource:resource,targetResource:resource,sourceFenceDigest:hash,
    newBackupDigest:hash,oldAuthSecretFingerprint:hash,newAuthSecretFingerprint:hash,requestedAt:z.number().int().positive(),expiresAt:z.number().int().positive()}).strict();
export type EmergencyReleaseManifest=z.infer<typeof releaseSchema>;
const providerSchema=z.object({releaseDigest:hash,sourceResource:resource,targetResource:resource,sourceFenceDigest:hash,
    sourceFenceKind:z.enum(['provider-confirmed-deletion','provider-roles-and-traffic-fenced']),oldSourceWritesImpossible:z.literal(true),
    newBackupDigest:hash,separateBackupRestorable:z.literal(true),oldAuthSecretFingerprint:hash,newAuthSecretFingerprint:hash,
    freshSecretPrepared:z.literal(true),targetNetworkClosed:z.literal(true),workersStopped:z.literal(true),checkedAtMs:z.number().int().positive()}).strict();
export type EmergencyProviderReleaseEvidence=z.infer<typeof providerSchema>;
export type SignedEmergencyProviderReleaseEvidence={evidence:EmergencyProviderReleaseEvidence;signature:string};
export type EmergencyReadinessEvidence={claimId:string;restoreId:string;approvalDigest:string;checkedAtMs:number;readyForSeparateReleaseAuthorization:true;runtimeStillClosed:true;requiresSourceFenceAndSecretRotation:true};
export function emergencyReleaseBytes(raw:unknown){
    const x=releaseSchema.parse(raw);
    return canonicalEmergencyRelease(x);
}
export function emergencyReleaseDigest(x:EmergencyReleaseManifest){return createHash('sha256').update(emergencyReleaseBytes(x)).digest('hex');}
export function emergencyProviderReleaseBytes(raw:unknown){
    const e=providerSchema.parse(raw);
    return canonicalEmergencyProviderRelease(e);
}
function checkSignature(message:Buffer,signature:unknown,key:KeyObject){
    if(typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature))return false;
    const bytes=Buffer.from(signature,'base64');
    return bytes.toString('base64')===signature&&key.asymmetricKeyType==='ed25519'&&verify(null,message,key,bytes);
}
export function readEmergencyRelease(raw:unknown,now=Date.now()){
    const p=releaseSchema.safeParse(raw);if(!p.success)return null;
    const m=p.data;
    return m.requestedAt<=now&&m.expiresAt>now&&m.expiresAt>m.requestedAt&&m.expiresAt-m.requestedAt<=120000&&
        m.sourceEntryId!==m.targetEntryId&&distinctRecoveryProviderResources(m.sourceResource,m.targetResource)&&m.oldAuthSecretFingerprint!==m.newAuthSecretFingerprint?m:null;
}
/** Require positive authenticated provider observation. Mere timeout, inability
 * to connect, or generic HTTP 404 is never sufficient evidence of source
 * deletion/fencing. A newly generated secret is still only a preparation:
 * actual deployment and traffic admission must separately prove its use. */
function verifyProvider(m:EmergencyReleaseManifest,raw:SignedEmergencyProviderReleaseEvidence,key:KeyObject,now=Date.now()){
    const p=providerSchema.safeParse(raw?.evidence);
    if(!p.success)return null;
    const e=p.data,bytes=emergencyProviderReleaseBytes(e);
    if(e.releaseDigest!==emergencyReleaseDigest(m)||e.sourceResource!==m.sourceResource||e.targetResource!==m.targetResource||
        e.sourceFenceDigest!==m.sourceFenceDigest||e.newBackupDigest!==m.newBackupDigest||
        e.oldAuthSecretFingerprint!==m.oldAuthSecretFingerprint||e.newAuthSecretFingerprint!==m.newAuthSecretFingerprint||
        e.checkedAtMs>now||now-e.checkedAtMs>60000||!checkSignature(bytes,raw.signature,key))return null;
    return createHash('sha256').update(bytes).update(Buffer.from(raw.signature,'base64')).digest('hex');
}
type Owner={owner_id:string;key_fingerprint:string;public_key:string;generation:number;active:boolean};
/** Admission only, no provider mutation. Locks in the exact independently
 * reapproved set and positive current source fence + separately restored backup
 * proof. Further identity/grant decisions are denied once this claim exists.
 * An emergency release worker must implement subsequent one-shot deployment,
 * secret rotation proof, closed role opening, and separate traffic admission. */
export class PostgresEmergencyReleaseAdmission{
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,private readonly installationId:string,private readonly providerPublicKey:KeyObject|string){}
    async reserve(input:{manifest:unknown;ownerSignature:unknown;providerEvidence:SignedEmergencyProviderReleaseEvidence;approvalSnapshot:EmergencyReapprovalSnapshot;readiness:EmergencyReadinessEvidence}){
        const m=readEmergencyRelease(input.manifest),s=input.approvalSnapshot,r=input.readiness,now=Date.now();
        if(!m||!s||!r||m.installationId!==this.installationId||m.approvalDigest!==s.approvalDigest||s.approvalDigest!==emergencyApprovalDigest(s.approvals)||
            m.quarantineDigest!==s.quarantineDigest||m.claimId!==s.quarantine.claimId||m.restoreId!==s.quarantine.restoreId||m.receiptId!==s.quarantine.receiptId||
            m.catalogRevision!==s.quarantine.catalogRevision||m.keyGeneration!==s.quarantine.keyGeneration||m.sourceEntryId!==s.quarantine.sourceEntryId||
            m.targetEntryId!==s.quarantine.targetEntryId||m.targetResource!==s.quarantine.targetResource||
            r.claimId!==m.claimId||r.restoreId!==m.restoreId||r.approvalDigest!==m.approvalDigest||!Number.isSafeInteger(r.checkedAtMs)||r.checkedAtMs>now||now-r.checkedAtMs>60000||
            r.readyForSeparateReleaseAuthorization!==true||r.runtimeStillClosed!==true||r.requiresSourceFenceAndSecretRotation!==true)return null;
        try{
            const provider=typeof this.providerPublicKey==='string'?createPublicKey(this.providerPublicKey):this.providerPublicKey;
            const providerReceipt=verifyProvider(m,input.providerEvidence,provider);
            if(!providerReceipt)return null;
            return await this.control.$transaction(async tx=>{
                const v=await lockBackupRegistryView(tx,this.installationId);
                if(!v||v.operation||v.revision!==m.catalogRevision||v.catalog.revision!==v.revision||v.catalog.activeDatabaseId!==m.sourceEntryId||
                    v.catalog.entries.some(e=>e.id===m.targetEntryId)||!v.catalog.entries.some(e=>e.id===m.sourceEntryId&&e.managed))return null;
                const [owner]=await tx.$queryRaw<Owner[]>`SELECT owner_id,key_fingerprint,public_key,generation,active FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid`;
                if(!owner?.active||owner.generation!==m.keyGeneration||owner.key_fingerprint!==s.quarantine.ownerFingerprint||owner.owner_id!==s.registeredOwnerId||
                    ownerRecoveryKeyFingerprint(provider)===owner.key_fingerprint||!checkSignature(emergencyReleaseBytes(m),input.ownerSignature,createPublicKey(owner.public_key))||
                    ownerRecoveryKeyFingerprint(createPublicKey(owner.public_key))!==owner.key_fingerprint)return null;
                const [restore]=await tx.$queryRaw<Array<{identity_digest:string}>>`SELECT emergency_evidence->>'identityDigest' AS identity_digest
                    FROM mrnode_control.restore_request WHERE installation_id=${m.installationId}::uuid AND restore_id=${m.restoreId}::uuid AND receipt_id=${m.receiptId}::uuid AND emergency_claim_id=${m.claimId}::uuid
                    AND catalog_revision=${m.catalogRevision} AND source_entry_id=${m.sourceEntryId} AND target_entry_id=${m.targetEntryId} AND target_resource=${m.targetResource}
                    AND owner_id=${'offline:'+owner.key_fingerprint} AND session_version=${m.keyGeneration} AND emergency_verified_at IS NOT NULL AND completed_at IS NULL`;
                if(!restore||restore.identity_digest!==m.quarantineDigest)return null;
                const rows=await tx.$queryRaw<Array<{decision:unknown;decision_digest:string;target_evidence_digest:string|null;verified_at:Date|null}>>`SELECT decision,decision_digest,target_evidence_digest,verified_at
                    FROM mrnode_control.emergency_reapproval WHERE installation_id=${m.installationId}::uuid AND restore_id=${m.restoreId}::uuid AND claim_id=${m.claimId}::uuid`;
                if(rows.length!==s.approvals.length)return null;
                for(const row of rows){
                    const d=readEmergencyReapproval(row.decision);
                    if(!d||reapprovalDigest(d)!==row.decision_digest||!row.verified_at||!s.approvals.some(a=>a.decisionDigest===row.decision_digest&&a.targetEvidenceDigest===row.target_evidence_digest))return null;
                }
                if(!s.approvals.some(a=>a.decision.kind==='owner-account'&&a.decision.accountId===owner.owner_id)||m.expiresAt<=Date.now())return null;
                const digest=emergencyReleaseDigest(m);
                const changed=await tx.$executeRaw`INSERT INTO mrnode_control.emergency_release(release_id,installation_id,restore_id,claim_id,catalog_revision,approval_digest,release_digest,provider_receipt_digest,provider_key_fingerprint,manifest)
                    VALUES(${m.releaseId}::uuid,${m.installationId}::uuid,${m.restoreId}::uuid,${m.claimId}::uuid,${m.catalogRevision},${m.approvalDigest},${digest},${providerReceipt},${ownerRecoveryKeyFingerprint(provider)},${JSON.stringify(m)}::jsonb)
                    ON CONFLICT DO NOTHING`;
                return changed===1?{releaseId:m.releaseId,releaseDigest:digest,state:'reserved' as const,requiresHostedLaunch:true as const,activeConnectionChanged:false as const}:null;
            });
        }catch{return null;}
    }
}

/** Only isolated operator composition. Input never includes browser-provided
 * readiness or approval snapshot; both are independently collected afresh. */
export function createEmergencyReleaseAdmissionWorkflow(deps:{
    registry:Pick<PostgresEmergencyReleaseAdmission,'reserve'>;
    readIndependentApprovals():Promise<EmergencyReapprovalSnapshot|null>;
    inspectReadiness():Promise<EmergencyReadinessEvidence|null>;
}){
    return async (input:{manifest:unknown;ownerSignature:unknown;providerEvidence:SignedEmergencyProviderReleaseEvidence;signal:AbortSignal})=>{
        try{
            if(input.signal.aborted||!readEmergencyRelease(input.manifest))return null;
            const approvalSnapshot=await deps.readIndependentApprovals(),readiness=await deps.inspectReadiness();
            if(!approvalSnapshot||!readiness||input.signal.aborted)return null;
            return await deps.registry.reserve({manifest:input.manifest,ownerSignature:input.ownerSignature,providerEvidence:input.providerEvidence,approvalSnapshot,readiness});
        }catch{return null;}
    };
}
