import 'server-only';
import {createHash,createPublicKey,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import {isRecoveryProviderResource,distinctRecoveryProviderResources} from './provider-resource-id.mjs';
import type {PrismaClient} from '@prisma/client';
import {lockBackupRegistryView} from './control-registry';
import {ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
import type {EmergencyReadinessEvidence} from './emergency-release-admission';
const uuid=z.uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/),resource=z.string().refine(isRecoveryProviderResource);
const schema=z.object({installationId:uuid,releaseId:uuid,restoreId:uuid,claimId:uuid,operationRevision:z.number().int().min(0).max(2147483647),
    deploymentId:z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),sourceResource:resource,targetResource:resource,sourceFenceDigest:hash,approvalDigest:hash,newAuthSecretFingerprint:hash,
    oldSourceWritesImpossible:z.literal(true),targetPrivate:z.literal(true),accessRechecked:z.literal(true),actualSecretApplied:z.literal(true),workersStopped:z.literal(true),
    checkedAtMs:z.number().int().positive()}).strict().refine(e=>distinctRecoveryProviderResources(e.sourceResource,e.targetResource));
export type EmergencyOpenProviderEvidence=z.infer<typeof schema>;
export function emergencyOpenEvidenceBytes(raw:unknown){
    const e=schema.parse(raw);
    return Buffer.from(JSON.stringify(['MRNODE_EMERGENCY_OPEN_EVIDENCE_V1',e.installationId,e.releaseId,e.restoreId,e.claimId,e.operationRevision,e.deploymentId,
        e.sourceResource,e.targetResource,e.sourceFenceDigest,e.approvalDigest,e.newAuthSecretFingerprint,e.oldSourceWritesImpossible,e.targetPrivate,e.accessRechecked,e.actualSecretApplied,e.workersStopped,e.checkedAtMs]),'utf8');
}
/** Private provider operator. Verifies a signed actual deployment observation
 * and fresh read-only candidate check. No secret value, URL, or app data is
 * recorded. A separate one-shot runtime launch/traffic claim remains necessary. */
export class PostgresEmergencyOpenEvidence{
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,private readonly installationId:string,private readonly providerPublicKey:KeyObject|string){}
    async publish(input:{evidence:unknown;signature:unknown;readiness:EmergencyReadinessEvidence}){
        const parsed=schema.safeParse(input.evidence),r=input.readiness,now=Date.now();
        if(!parsed.success||!r||typeof input.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(input.signature))return false;
        const e=parsed.data;
        if(e.installationId!==this.installationId||e.checkedAtMs>now||now-e.checkedAtMs>60000||!Number.isSafeInteger(r.checkedAtMs)||r.checkedAtMs>now||now-r.checkedAtMs>60000||
            r.claimId!==e.claimId||r.restoreId!==e.restoreId||r.approvalDigest!==e.approvalDigest||!r.readyForSeparateReleaseAuthorization||!r.runtimeStillClosed||!r.requiresSourceFenceAndSecretRotation)return false;
        try{
            const key=typeof this.providerPublicKey==='string'?createPublicKey(this.providerPublicKey):this.providerPublicKey;
            const fingerprint=ownerRecoveryKeyFingerprint(key),sig=Buffer.from(input.signature,'base64'),bytes=emergencyOpenEvidenceBytes(e);
            if(sig.toString('base64')!==input.signature||!verify(null,bytes,key,sig))return false;
            return await this.control.$transaction(async tx=>{
                const v=await lockBackupRegistryView(tx,this.installationId);
                if(!v?.operation||v.operation.id!==e.releaseId||v.operation.state.emergencyReleaseId!==e.releaseId||v.operation.state.phase!=='open-target'||v.revision!==e.operationRevision)return false;
                const [release]=await tx.$queryRaw<Array<{ok:boolean}>>`SELECT (r.started_at IS NOT NULL AND r.completed_at IS NULL AND r.provider_key_fingerprint=${fingerprint}
                    AND r.approval_digest=${e.approvalDigest} AND r.manifest->>'sourceResource'=${e.sourceResource} AND r.manifest->>'targetResource'=${e.targetResource}
                    AND r.manifest->>'sourceFenceDigest'=${e.sourceFenceDigest} AND r.manifest->>'newAuthSecretFingerprint'=${e.newAuthSecretFingerprint}
                    AND s.deployment_id=${e.deploymentId} AND s.completed_at IS NOT NULL AND i.active AND rr.owner_id=('offline:'||i.key_fingerprint) AND rr.session_version=i.generation
                    AND NOT EXISTS(SELECT 1 FROM mrnode_control.switch_step_claim sc WHERE sc.installation_id=r.installation_id AND sc.operation_id=r.release_id AND sc.revision=${e.operationRevision})) AS ok
                    FROM mrnode_control.emergency_release r JOIN mrnode_control.restore_request rr ON rr.restore_id=r.restore_id
                    JOIN mrnode_control.owner_recovery_identity i ON i.installation_id=r.installation_id
                    JOIN mrnode_control.switch_step_claim s ON s.installation_id=r.installation_id AND s.operation_id=r.release_id AND s.revision=${e.operationRevision-1}
                    WHERE r.installation_id=${e.installationId}::uuid AND r.release_id=${e.releaseId}::uuid AND r.restore_id=${e.restoreId}::uuid AND r.claim_id=${e.claimId}::uuid`;
                if(release?.ok!==true)return false;
                const digest=createHash('sha256').update(bytes).update(sig).digest('hex');
                // Before OPEN claim only, renewable for a fresh observation
                // if a sleeping free host has not launched yet.
                const written=await tx.$executeRaw`INSERT INTO mrnode_control.emergency_release_open_observation(release_id,installation_id,operation_revision,deployment_id,approval_digest,new_secret_fingerprint,
                    provider_receipt_digest,checked_at,source_fenced,target_private,access_rechecked,secret_applied,workers_stopped)
                    VALUES(${e.releaseId}::uuid,${e.installationId}::uuid,${e.operationRevision},${e.deploymentId},${e.approvalDigest},${e.newAuthSecretFingerprint},
                        ${digest},${new Date(e.checkedAtMs)},true,true,true,true,true)
                    ON CONFLICT(release_id) DO UPDATE SET provider_receipt_digest=EXCLUDED.provider_receipt_digest,checked_at=EXCLUDED.checked_at
                    WHERE mrnode_control.emergency_release_open_observation.installation_id=EXCLUDED.installation_id
                      AND mrnode_control.emergency_release_open_observation.operation_revision=EXCLUDED.operation_revision
                      AND mrnode_control.emergency_release_open_observation.deployment_id=EXCLUDED.deployment_id
                      AND mrnode_control.emergency_release_open_observation.approval_digest=EXCLUDED.approval_digest
                      AND mrnode_control.emergency_release_open_observation.new_secret_fingerprint=EXCLUDED.new_secret_fingerprint
                      AND mrnode_control.emergency_release_open_observation.checked_at<EXCLUDED.checked_at`;
                return written===1;
            });
        }catch{return false;}
    }
}
