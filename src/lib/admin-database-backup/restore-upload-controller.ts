import 'server-only';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import type {BackupCommand,ProtectedCommandResult} from './protected-command';
import type {PostgresRestoreUploadTickets,UploadClaim,VerifiedStageProof} from './restore-upload-ticket';

const maxBytes=256*1024*1024;
const safeHeaders={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers:safeHeaders});
const reply=(value:unknown)=>Response.json(value,{headers:safeHeaders});
const authRequest=z.object({catalogRevision:z.number().int().min(0).max(2147483647),
    password:z.string().min(1).max(72).refine(value=>Buffer.byteLength(value,'utf8')<=72)}).strict();
function originAllowed(request:Request,expected:string){
    try{const u=new URL(expected),site=request.headers.get('sec-fetch-site');
        return u.protocol==='https:'&&u.origin===expected&&request.headers.get('origin')===expected&&(!site||site==='same-origin');}
    catch{return false;}
}
async function readSmall(request:Request){
    if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||!request.body)return null;
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(5000)]);
    const reader=request.body.getReader(),chunks:Uint8Array[]=[];
    let size=0;
    const cancel=()=>{void reader.cancel().catch(()=>{});};
    signal.addEventListener('abort',cancel,{once:true});
    try{for(;;){const n=await reader.read();if(signal.aborted)return null;if(n.done)break;
        size+=n.value.byteLength;if(size>2048){cancel();return null;}chunks.push(n.value);}
        return authRequest.safeParse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks))));}
    catch{return null;}finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}
type TicketInput={command:Extract<BackupCommand,{kind:'restore-separate'}>;password:string};
type TicketStore=Pick<PostgresRestoreUploadTickets,'issue'|'claim'|'verifyStage'>;
type VerifiedStaging={
    /** Signature and independent stage identity already verified by trusted
     * operator adapter. A browser-supplied digest is never adequate proof. */
    proof:VerifiedStageProof;
    discard():Promise<void>;
};

export function createRestoreUploadAuthorizationController(input:{
    enabled:boolean;
    trustedOrigin:string;
    tickets:Pick<TicketStore,'issue'>;
    reauthenticate<T>(request:TicketInput,dispatch:(command:BackupCommand,owner:CatalogOwner)=>Promise<T>):Promise<ProtectedCommandResult<T>>;
}){
    return async(request:Request)=>{
        if(!input.enabled)return deny(404);
        if(request.method!=='POST')return deny(405);
        if(!originAllowed(request,input.trustedOrigin))return deny(403);
        const raw=await readSmall(request);
        if(!raw?.success||request.signal.aborted)return deny(400);
        try{
            const receiptId=randomUUID();
            const result=await input.reauthenticate({command:{kind:'restore-separate',receiptId,catalogRevision:raw.data.catalogRevision},password:raw.data.password},
                async(command,owner)=>command.kind==='restore-separate'&&!request.signal.aborted?
                    input.tickets.issue({owner,receiptId:command.receiptId,catalogRevision:command.catalogRevision}):null);
            if(result.status!=='submitted')return deny(result.status==='throttled'?429:result.status==='invalid-request'?400:403);
            return result.result?reply(result.result):deny(409);
        }catch{return deny(503);}
    };
}

/** Internal encrypted-stage HTTP controller, no recovery key, decrypted dump,
 * live restore, or database creation. The browser uploads a binary file with
 * a one-time authorization scoped to its current owner session and catalog.
 * The stage is verified separately from the main database. */
export function createRestoreUploadController(input:{
    enabled:boolean;
    trustedOrigin:string;
    tickets:Pick<TicketStore,'claim'|'verifyStage'>;
    currentOwner():Promise<CatalogOwner|null>;
    stageVerifiedEnvelope(claim:UploadClaim,body:ReadableStream<Uint8Array>,size:number,signal:AbortSignal):Promise<VerifiedStaging|null>;
}){
    return async(request:Request)=>{
        if(!input.enabled)return deny(404);
        if(request.method!=='POST')return deny(405);
        if(!originAllowed(request,input.trustedOrigin))return deny(403);
        const authorization=request.headers.get('authorization')??'';
        const match=/^Bearer ([a-f0-9]{64})$/.exec(authorization);
        const length=request.headers.get('content-length');
        if(!match||request.headers.get('content-type')!=='application/octet-stream'||!request.body||
            !length||!/^\d{1,9}$/.test(length)||Number(length)<=72||Number(length)>maxBytes)return deny(400);
        const abort=new AbortController();
        const signal=AbortSignal.any([request.signal,abort.signal,AbortSignal.timeout(120000)]);
        let stage:VerifiedStaging|null=null,accepted=false,bytes=0;
        try{
            const owner=await input.currentOwner();
            if(!owner||signal.aborted)return deny(403);
            const claim=await input.tickets.claim(match[1],owner);
            if(!claim||signal.aborted)return deny(409);
            const size=Number(length);
            const metered=request.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
                transform(chunk,controller){bytes+=chunk.byteLength;if(signal.aborted||bytes>size)throw new Error('Invalid upload');controller.enqueue(chunk);},
                flush(){if(signal.aborted||bytes!==size)throw new Error('Invalid upload');},
            }),{signal});
            stage=await input.stageVerifiedEnvelope(claim,metered,size,signal);
            if(!stage||signal.aborted||bytes!==size||stage.proof.archiveBytes!==size||stage.proof.receiptId!==claim.receiptId)return deny(400);
            const latest=await input.currentOwner();
            if(!latest||latest.id!==owner.id||latest.email!==owner.email||latest.sessionVersion!==owner.sessionVersion||signal.aborted)return deny(403);
            if(!await input.tickets.verifyStage(claim,owner,stage.proof)||signal.aborted)return deny(409);
            accepted=true;
            return reply({status:'verified',receiptId:claim.receiptId});
        }catch{return deny(503);}
        finally{
            abort.abort();
            if(stage&&!accepted)await stage.discard().catch(()=>{});
        }
    };
}
