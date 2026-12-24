import 'server-only';
import {createPrivateKey,createPublicKey,type KeyObject} from 'node:crypto';
import type {PostgresRestoreRequests,RestoreReservation} from './restore-request';
import {publicKeyFingerprint,signOfflineRestorePlan,type SignedRestorePlan} from './offline-restore-plan.mjs';

type ReadyTarget={
    resource:string;url:string;database:string;role:string;caSha256:string;
    sourceResource:string;sourceHost:string;
    physicalSeparation:true;empty:true;runtimeLoginClosed:true;restoreRoleRestricted:true;
    roleExpiresAtMs:number;
};
/** Only the separate operator, after one durable restore reservation and
 * independently provisioning/proving a fresh isolated target, may publish
 * the signed temporary plan. It does not perform the restore or activate the
 * database. Unknown issuance must be reconciled, not repeated. */
export async function issueOfflineRestorePlan(input:{
    reservation:RestoreReservation;
    registry:Pick<PostgresRestoreRequests,'claimProvisioning'|'recordPlanIssued'>;
    operatorPrivateKey:string;
    trustedArchiveSigner:KeyObject;
    provisionAndVerifyTarget(reservation:RestoreReservation,signal?:AbortSignal):Promise<ReadyTarget|null>;
    signal?:AbortSignal;
}):Promise<SignedRestorePlan|null>{
    try{
        const key=createPrivateKey(input.operatorPrivateKey);
        if(key.asymmetricKeyType!=='ed25519'||input.trustedArchiveSigner.type!=='public'||
            input.trustedArchiveSigner.asymmetricKeyType!=='ed25519'||createPublicKey(key).equals(input.trustedArchiveSigner))return null;
        const r=input.reservation;
        if(input.signal?.aborted||!await input.registry.claimProvisioning(r))return null;
        const target=await input.provisionAndVerifyTarget(r,input.signal);
        if(input.signal?.aborted)return null;
        if(!target||target.physicalSeparation!==true||target.empty!==true||target.runtimeLoginClosed!==true||
            target.restoreRoleRestricted!==true||target.database!==r.targetDatabase||target.role!==r.targetRole||
            target.sourceResource===target.resource)return null;
        const issuedAt=Date.now(),expiresAt=Math.min(issuedAt+10*60*1000,target.roleExpiresAtMs);
        if(!Number.isSafeInteger(expiresAt)||expiresAt<=issuedAt)return null;
        // Validate all fields and signature bytes before reserving issuance;
        // no ticket leaves this function unless the independent commit wins.
        const plan=signOfflineRestorePlan({installationId:r.installationId,receiptId:r.receiptId,catalogRevision:r.catalogRevision,
            restoreId:r.restoreId,ciphertextSha256:r.ciphertextSha256,archiveSignerSha256:publicKeyFingerprint(input.trustedArchiveSigner),
            sourceResource:target.sourceResource,sourceHost:target.sourceHost,targetResource:target.resource,targetUrl:target.url,
            caSha256:target.caSha256,issuedAt,expiresAt},key);
        return await input.registry.recordPlanIssued({reservation:r,targetResource:target.resource,targetDatabase:target.database,expiresAt:new Date(expiresAt)})?plan:null;
    }catch{return null;}
}
