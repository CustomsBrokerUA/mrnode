import 'server-only';
import { timingSafeEqual } from 'node:crypto';
import type { BackupBindingChallenge,BackupBindingProof } from './backup-binding-proof';

const maxBytes=4096;
const proofPath='/internal/mrnode/backup-proof';
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const denied=(status:number)=>new Response(null,{status,headers});
const validBearer=(value:string)=>/^[A-Za-z0-9_-]{32,128}$/.test(value);
async function boundedJson(body:ReadableStream<Uint8Array>|null,signal:AbortSignal){
    if(!body||signal.aborted)return null;
    const reader=body.getReader();let total=0;const chunks:Uint8Array[]=[];
    const cancel=()=>{void reader.cancel().catch(()=>{});};
    signal.addEventListener('abort',cancel,{once:true});
    try{
        for(;;){const n=await reader.read();if(signal.aborted)return null;if(n.done)break;
            total+=n.value.byteLength;if(total>maxBytes){cancel();return null;}chunks.push(n.value);}
        return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
    }catch{return null;}
    finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}

/** Only at a separately hosted independent operator. The scoped caller token
 * grants an assertion request, not a provider mutation or database password.
 * Requires a trusted TLS ingress operated separately; no public application
 * route and no raw signed assertion or credential in logs. */
export function createBackupProofHandler(input:{
    callerToken:string;
    issue(value:unknown,signal:AbortSignal):Promise<BackupBindingProof|null>;
}){
    if(!validBearer(input.callerToken))throw new Error('Backup proof transport invalid');
    const expected=Buffer.from('Bearer '+input.callerToken);
    return async(request:Request):Promise<Response>=>{
        try{
            const url=new URL(request.url),actual=Buffer.from(request.headers.get('authorization')??'');
            if(url.protocol!=='https:'||url.pathname!==proofPath||url.search||request.method!=='POST'||
                request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json')return denied(404);
            if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return denied(403);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(8000)]);
            const body=await boundedJson(request.body,signal);
            if(!body||signal.aborted)return denied(400);
            const proof=await input.issue(body,signal);
            return proof&&!signal.aborted?new Response(JSON.stringify(proof),{status:200,headers}):denied(503);
        }catch{return denied(503);}
    };
}

/** Fixed HTTPS authority origin; no request-supplied URL, redirect, retries,
 * scope escalation, or provider API token in the application process. */
export function createBackupProofClient(input:{
    operatorOrigin:string;
    callerToken:string;
    fetchImpl?:typeof fetch;
}){
    const url=new URL(input.operatorOrigin);
    if(url.protocol!=='https:'||url.origin!==input.operatorOrigin||url.username||url.password||
        !validBearer(input.callerToken))throw new Error('Backup proof transport invalid');
    const endpoint=url.origin+proofPath,fetcher=input.fetchImpl??fetch;
    const token=input.callerToken;
    return async(challenge:BackupBindingChallenge,cancel:AbortSignal):Promise<unknown>=>{
        try{
            const signal=AbortSignal.any([cancel,AbortSignal.timeout(7000)]);
            if(signal.aborted)return null;
            const result=await fetcher(endpoint,{method:'POST',redirect:'error',cache:'no-store',
                headers:{Authorization:'Bearer '+token,'Content-Type':'application/json',Accept:'application/json'},
                body:JSON.stringify(challenge),signal});
            if(result.status!==200||signal.aborted)return null;
            return await boundedJson(result.body,signal);
        }catch{return null;}
    };
}
