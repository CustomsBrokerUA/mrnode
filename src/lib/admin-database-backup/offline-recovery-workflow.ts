import 'server-only';
import {randomUUID,type KeyObject} from 'node:crypto';
import type {PostgresOfflineOwnerRecovery} from './offline-owner-recovery';
import type {PostgresControlRegistry} from './control-registry';
import type {PostgresRestoreUploadTickets} from './restore-upload-ticket';
import type {PostgresRestoreRequests,RestoreReservation} from './restore-request';
import {verifyOfflineRestorePlan,type SignedRestorePlan} from './offline-restore-plan.mjs';
import {createOfflineOwnerGateway} from './offline-owner-gateway';
import {createRestoreUploadController} from './restore-upload-controller';
/** Only an independent HTTPS gateway. Signed offline owner proof scopes
 * stage authorization and separate receipt-bound plan preparation. App DB
 * is never consulted. Staging uses the existing verified encrypted envelope
 * adapter; plan request must use pinned trusted signer/target transport.
 * Nothing here can activate/delete a DB or publish a reusable app session. */
export function createOfflineRecoveryWorkflow(input:{
    trustedOrigin:string;trustedOperator:KeyObject;trustedArchiveSigner:KeyObject;
    auth:Pick<PostgresOfflineOwnerRecovery,'issue'|'consume'|'currentOfflineOwner'>;
    registry:Pick<PostgresControlRegistry,'read'>;
    tickets:Pick<PostgresRestoreUploadTickets,'issue'|'claim'|'verifyStage'>;
    requests:Pick<PostgresRestoreRequests,'reserve'>;
    stageVerifiedEnvelope:Parameters<typeof createRestoreUploadController>[0]['stageVerifiedEnvelope'];
    requestPlan(reservation:RestoreReservation,signal:AbortSignal):Promise<SignedRestorePlan|null>;
    /** Configured only by independent operator, never available to browser or app DB. */
    quarantineIsolated?:Parameters<typeof createOfflineOwnerGateway>[0]['quarantineIsolated'];
    emergencyStatus?:Parameters<typeof createOfflineOwnerGateway>[0]['emergencyStatus'];
}){
    const owner=()=>input.auth.currentOfflineOwner();
    const gateway=createOfflineOwnerGateway({auth:input.auth,registry:input.registry,quarantineIsolated:input.quarantineIsolated,emergencyStatus:input.emergencyStatus,
        stageArchive:async(c,signal)=>{
            const current=await owner();
            if(!current||current.sessionVersion!==c.keyGeneration||signal.aborted)return null;
            return input.tickets.issue({owner:current,receiptId:randomUUID(),catalogRevision:c.catalogRevision});
        },
        prepareIsolated:async(c,signal)=>{
            const current=await owner();
            if(!current||current.sessionVersion!==c.keyGeneration||!c.receiptId||signal.aborted)return null;
            const reservation=await input.requests.reserve({owner:current,receiptId:c.receiptId,catalogRevision:c.catalogRevision,authorizedRestore:true});
            if(!reservation||signal.aborted)return null;
            const plan=await input.requestPlan(reservation,signal),latest=await owner();
            if(!plan||latest?.id!==current.id||latest.sessionVersion!==current.sessionVersion||signal.aborted)return null;
            const verified=verifyOfflineRestorePlan(plan,input.trustedOperator,input.trustedArchiveSigner);
            return verified.installationId===reservation.installationId&&verified.restoreId===reservation.restoreId&&verified.receiptId===reservation.receiptId&&
                verified.catalogRevision===reservation.catalogRevision&&verified.ciphertextSha256===reservation.ciphertextSha256&&
                verified.target.database===reservation.targetDatabase&&verified.target.user===reservation.targetRole?plan:null;
        },
    });
    const stage=createRestoreUploadController({enabled:true,trustedOrigin:input.trustedOrigin,tickets:input.tickets,currentOwner:owner,stageVerifiedEnvelope:input.stageVerifiedEnvelope});
    return async(request:Request)=>{
        try{
            const url=new URL(request.url);
            if(url.origin!==input.trustedOrigin||url.protocol!=='https:'||url.search)return new Response(null,{status:404});
            return url.pathname==='/internal/mrnode/offline-owner/stage'?stage(request):gateway(request);
        }catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});}
    };
}
