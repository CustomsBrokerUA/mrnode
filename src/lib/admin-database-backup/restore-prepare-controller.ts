import 'server-only';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import type {BackupCommand,ProtectedCommandResult} from './protected-command';
import type {PostgresRestoreRequests,RestoreReservation} from './restore-request';
import type {SignedRestorePlan} from './offline-restore-plan.mjs';

const inputSchema=z.object({receiptId:z.string().uuid(),catalogRevision:z.number().int().min(0).max(2147483647),
    password:z.string().min(1).max(72).refine(p=>Buffer.byteLength(p,'utf8')<=72)}).strict();
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
type CommandInput={command:Extract<BackupCommand,{kind:'restore-separate'}>;password:string};
function allowedOrigin(request:Request,expected:string){
    try{const u=new URL(expected),site=request.headers.get('sec-fetch-site');return u.protocol==='https:'&&u.origin===expected&&
        request.headers.get('origin')===expected&&(!site||site==='same-origin');}catch{return false;}
}
async function small(request:Request){
    if(!request.body||request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return null;
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
    const reader=request.body.getReader(),chunks:Uint8Array[]=[];let n=0;
    const cancel=()=>{void reader.cancel().catch(()=>{});};signal.addEventListener('abort',cancel,{once:true});
    try{for(;;){const p=await reader.read();if(signal.aborted)return null;if(p.done)break;n+=p.value.byteLength;
        if(n>2048){cancel();return null;}chunks.push(p.value);}
        return inputSchema.safeParse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks))));}
    catch{return null;}finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}

/** Second explicit owner action after an encrypted staging receipt. Reserves
 * separate restoration only, requests a verified signed plan from the
 * independent operator, never creates/opens/overwrites a database itself.
 * Unknown plan result remains reserved; no automatic retry. */
export function createRestorePrepareController(input:{
    enabled:boolean;trustedOrigin:string;registry:Pick<PostgresRestoreRequests,'reserve'>;
    reauthenticate<T>(request:CommandInput,dispatch:(command:BackupCommand,owner:CatalogOwner)=>Promise<T>):Promise<ProtectedCommandResult<T>>;
    currentOwner():Promise<CatalogOwner|null>;
    requestPlan(reservation:RestoreReservation,signal:AbortSignal):Promise<SignedRestorePlan|null>;
}){
    return async(request:Request)=>{
        if(!input.enabled)return deny(404);
        if(request.method!=='POST')return deny(405);
        if(!allowedOrigin(request,input.trustedOrigin))return deny(403);
        const parsed=await small(request);
        if(!parsed?.success||request.signal.aborted)return deny(400);
        try{
            const {receiptId,catalogRevision,password}=parsed.data;
            const result=await input.reauthenticate({command:{kind:'restore-separate',receiptId,catalogRevision},password},async(command,owner)=>{
                if(command.kind!=='restore-separate'||request.signal.aborted)return null;
                const reservation=await input.registry.reserve({owner,receiptId:command.receiptId,catalogRevision:command.catalogRevision,authorizedRestore:true});
                if(!reservation||request.signal.aborted)return null;
                const plan=await input.requestPlan(reservation,request.signal);
                if(!plan||request.signal.aborted)return null;
                const latest=await input.currentOwner();
                return latest&&latest.id===owner.id&&latest.email===owner.email&&latest.sessionVersion===owner.sessionVersion?plan:null;
            });
            if(result.status!=='submitted')return deny(result.status==='throttled'?429:result.status==='invalid-request'?400:403);
            if(!result.result)return deny(503);
            // This deliberately contains a short-lived separate restore role
            // credential for the owner offline helper. No app/source credential.
            return new Response(JSON.stringify(result.result),{status:200,headers:{...headers,'Content-Type':'application/json',
                'Content-Disposition':'attachment; filename="mrnode-restore-plan.json"'}});
        }catch{return deny(503);}
    };
}
