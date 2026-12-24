import 'server-only';
import {z} from 'zod';
import {bodyJson} from './restore-plan-transport';
import type {PostgresOfflineOwnerRecovery,OwnerRecoveryChallenge} from './offline-owner-recovery';
import type {SignedRestorePlan} from './offline-restore-plan.mjs';
import type {PostgresControlRegistry} from './control-registry';
import type {PostgresEmergencyQuarantine} from './emergency-quarantine-registry';
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
const requestSchema=z.object({request:z.unknown(),signature:z.string().max(128)}).strict();
const proofSchema=z.object({challenge:z.unknown(),signature:z.string().max(128)}).strict();
/** Independent HTTPS service only. No app session, no source DB client and no
 * private key. Inspection returns a minimal status, never DB URLs, client
 * data, credential hashes or operator secrets. Prepare-isolated requires a
 * separately configured handler that cannot open traffic or switch/delete. */
export function createOfflineOwnerGateway(input:{
    auth:Pick<PostgresOfflineOwnerRecovery,'issue'|'consume'>;
    registry:Pick<PostgresControlRegistry,'read'>;
    stageArchive?: (challenge:OwnerRecoveryChallenge,signal:AbortSignal)=>Promise<{ticket:string;receiptId:string;expiresAt:string}|null>;
    prepareIsolated?: (challenge:OwnerRecoveryChallenge,signal:AbortSignal)=>Promise<SignedRestorePlan|null>;
    quarantineIsolated?: (challenge:OwnerRecoveryChallenge,signal:AbortSignal)=>Promise<boolean>;
    emergencyStatus?:()=>ReturnType<PostgresEmergencyQuarantine['status']>;
}){
    return async(request:Request)=>{
        try{
            const url=new URL(request.url);
            if(url.protocol!=='https:'||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return deny(404);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(url.pathname.endsWith('/authorize')?120000:10000)]);
            if(url.pathname==='/internal/mrnode/offline-owner/challenge'){
                const parsed=requestSchema.safeParse(await bodyJson(request.body,signal,2048));
                if(!parsed.success||signal.aborted)return deny(400);
                const challenge=await input.auth.issue(parsed.data.request,parsed.data.signature);
                return challenge&&!signal.aborted?Response.json(challenge,{headers}):deny(403);
            }
            if(url.pathname!=='/internal/mrnode/offline-owner/authorize')return deny(404);
            const parsed=proofSchema.safeParse(await bodyJson(request.body,signal,2048));
            if(!parsed.success||signal.aborted)return deny(400);
            const challenge=await input.auth.consume(parsed.data.challenge,parsed.data.signature);
            if(!challenge||signal.aborted)return deny(403);
            if(challenge.purpose==='inspect'){
                const view=await input.registry.read();
                if(!view||view.revision!==challenge.catalogRevision||signal.aborted)return deny(503);
                const emergencyRecovery=input.emergencyStatus?await input.emergencyStatus():undefined;
                if(signal.aborted)return deny(503);
                return Response.json({status:'confirmed',revision:view.revision,
                    databases:view.catalog.entries.map(e=>({id:e.id,state:e.state,managed:e.managed,retentionHold:e.retentionHold})),
                    activeDatabaseId:view.catalog.activeDatabaseId,operation:view.operation?.state.phase??null,...(emergencyRecovery?{emergencyRecovery}:{})},{headers});
            }
            if(challenge.purpose==='stage-archive'&&input.stageArchive){
                const grant=await input.stageArchive(challenge,signal);
                return grant&&!signal.aborted?Response.json(grant,{headers}):deny(503);
            }
            if(challenge.purpose==='prepare-isolated'&&input.prepareIsolated){
                const plan=await input.prepareIsolated(challenge,signal);
                return plan&&!signal.aborted?new Response(JSON.stringify(plan),{status:200,headers:{...headers,'Content-Disposition':'attachment; filename="mrnode-restore-plan.json"'}}):deny(503);
            }
            if(challenge.purpose==='quarantine-isolated'&&input.quarantineIsolated){
                const quarantined=await input.quarantineIsolated(challenge,signal);
                return quarantined&&!signal.aborted?Response.json({status:'quarantined',requiresReapproval:true,activeConnectionChanged:false},{headers}):deny(503);
            }
            // Not provisioned: no side effect, no reusable session/token.
            return deny(503);
        }catch{return deny(503);}
    };
}
