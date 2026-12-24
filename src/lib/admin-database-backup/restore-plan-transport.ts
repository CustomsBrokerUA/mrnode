import 'server-only';
import {timingSafeEqual,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import type {RestoreReservation} from './restore-request';
import {verifyOfflineRestorePlan,type SignedRestorePlan} from './offline-restore-plan.mjs';

const path='/internal/mrnode/restore-plan',tokenPattern=/^[A-Za-z0-9_-]{32,128}$/;
const uuid=z.string().uuid(),entry=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/);
const reservationSchema=z.object({
    restoreId:uuid,receiptId:uuid,installationId:uuid,catalogRevision:z.number().int().min(0).max(2147483647),
    sourceEntryId:entry,targetEntryId:entry,ciphertextSha256:z.string().regex(/^[a-f0-9]{64}$/),
    targetDatabase:z.string().regex(/^mrnode_restore_[a-f0-9]{16}$/),targetRole:z.string().regex(/^mrnode_restore_role_[a-f0-9]{16}$/),
}).strict();
export function validReservation(value:unknown):RestoreReservation|null{
    const r=reservationSchema.safeParse(value);
    if(!r.success)return null;
    const v=r.data,suffix=v.restoreId.replace(/-/g,'').toLowerCase().slice(0,16);
    return v.targetEntryId==='restore-'+v.restoreId&&v.sourceEntryId!==v.targetEntryId&&
        v.targetDatabase==='mrnode_restore_'+suffix&&v.targetRole==='mrnode_restore_role_'+suffix?v:null;
}
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const denied=(status:number)=>new Response(null,{status,headers});
export async function bodyJson(body:ReadableStream<Uint8Array>|null,signal:AbortSignal,max:number){
    if(!body||signal.aborted)return null;
    const reader=body.getReader(),chunks:Uint8Array[]=[];let size=0;
    const cancel=()=>{void reader.cancel().catch(()=>{});};
    signal.addEventListener('abort',cancel,{once:true});
    try{for(;;){const n=await reader.read();if(signal.aborted)return null;if(n.done)break;
        size+=n.value.byteLength;if(size>max){cancel();return null;}chunks.push(n.value);}
        return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));}
    catch{return null;}finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}

/** Dedicated independent restore operator, no browser endpoint. One scoped
 * bearer can request a plan for an exact pre-existing durable reservation.
 * The trusted issuer must verify the reservation against the registry before
 * making any provider call. Return credential-bearing plan only over HTTPS. */
export function createRestorePlanOperatorHandler(input:{
    installationId:string;callerToken:string;
    issue(reservation:RestoreReservation,signal:AbortSignal):Promise<SignedRestorePlan|null>;
}){
    const installation=uuid.parse(input.installationId);
    if(!tokenPattern.test(input.callerToken))throw new Error('Restore plan transport invalid');
    const expected=Buffer.from('Bearer '+input.callerToken);
    return async(request:Request):Promise<Response>=>{
        try{
            const url=new URL(request.url),provided=Buffer.from(request.headers.get('authorization')??'');
            if(url.protocol!=='https:'||url.pathname!==path||url.search||request.method!=='POST'||
                request.headers.get('content-type')!=='application/json')return denied(404);
            if(provided.length!==expected.length||!timingSafeEqual(provided,expected))return denied(403);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(120000)]);
            const reservation=validReservation(await bodyJson(request.body,signal,4096));
            if(!reservation||reservation.installationId!==installation||signal.aborted)return denied(400);
            const plan=await input.issue(reservation,signal);
            if(!plan||signal.aborted)return denied(503);
            return Response.json(plan,{headers});
        }catch{return denied(503);}
    };
}

/** Runtime client to the exact separately provisioned HTTPS operator. The plan
 * includes temporary credentials, so verify its pinned operator signature and
 * exact reservation before returning; never log/retain response content. */
export function createRestorePlanClient(input:{
    installationId:string;operatorOrigin:string;callerToken:string;
    trustedOperator:KeyObject;trustedArchiveSigner:KeyObject;
    fetchImpl?:typeof fetch;
}){
    const target=new URL(input.operatorOrigin),installation=uuid.parse(input.installationId);
    if(target.protocol!=='https:'||target.origin!==input.operatorOrigin||target.username||target.password||!tokenPattern.test(input.callerToken)||
        input.trustedOperator.type!=='public'||input.trustedArchiveSigner.type!=='public'||
        input.trustedOperator.asymmetricKeyType!=='ed25519'||input.trustedArchiveSigner.asymmetricKeyType!=='ed25519'||
        input.trustedOperator.equals(input.trustedArchiveSigner))throw new Error('Restore plan transport invalid');
    const fetcher=input.fetchImpl??fetch;
    return async(reservation:RestoreReservation,cancel:AbortSignal):Promise<SignedRestorePlan|null>=>{
        try{
            const r=validReservation(reservation),signal=AbortSignal.any([cancel,AbortSignal.timeout(115000)]);
            if(!r||r.installationId!==installation||signal.aborted)return null;
            const result=await fetcher(target.origin+path,{method:'POST',headers:{Authorization:'Bearer '+input.callerToken,'Content-Type':'application/json'},
                body:JSON.stringify(r),cache:'no-store',redirect:'error',signal});
            if(result.status!==200||signal.aborted)return null;
            const raw=await bodyJson(result.body,signal,8192);
            const verified=verifyOfflineRestorePlan(raw,input.trustedOperator,input.trustedArchiveSigner);
            if(signal.aborted||verified.installationId!==installation||verified.restoreId!==r.restoreId||
                verified.receiptId!==r.receiptId||verified.catalogRevision!==r.catalogRevision||verified.ciphertextSha256!==r.ciphertextSha256||
                verified.target.database!==r.targetDatabase||verified.target.user!==r.targetRole)return null;
            return raw as SignedRestorePlan;
        }catch{return null;}
    };
}
