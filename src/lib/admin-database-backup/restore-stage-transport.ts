import 'server-only';
import {createPrivateKey,createPublicKey,sign,timingSafeEqual,verify,type KeyObject} from 'node:crypto';
import {Readable} from 'node:stream';
import {isAbsolute,join} from 'node:path';
import {lstat,readdir,rm} from 'node:fs/promises';
import {z} from 'zod';
import {stageVerifiedDatabaseBackup,type VerifiedEncryptedBackup} from './import';
import type {UploadClaim,VerifiedStageProof} from './restore-upload-ticket';

const stagePath='/internal/mrnode/restore-stage',discardPath='/internal/mrnode/restore-discard';
const headers={'Cache-Control':'no-store','Content-Type':'application/json'};
const deny=(status:number)=>new Response(null,{status,headers});
const uuid=z.string().uuid(),revision=z.number().int().min(0).max(2147483647);
const claimSchema=z.object({receiptId:uuid,catalogRevision:revision}).strict();
const proofSchema=z.object({receiptId:uuid,ciphertextSha256:z.string().regex(/^[a-f0-9]{64}$/),
    archiveBytes:z.number().int().min(73).max(256*1024*1024)}).strict();
const receiptSchema=z.object({installationId:uuid,claim:claimSchema,proof:proofSchema,expiresAt:z.number().int().positive(),
    signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/)}).strict();
const tokenPattern=/^[A-Za-z0-9_-]{32,128}$/;
const signatureBytes=(installation:string,claim:UploadClaim,proof:VerifiedStageProof,expiresAt:number)=>Buffer.from(JSON.stringify([
    'MRNODE_RESTORE_STAGE_V1',installation,claim.receiptId,claim.catalogRevision,proof.receiptId,proof.ciphertextSha256,proof.archiveBytes,expiresAt,
]),'utf8');

/** Sweep only expired directories created by stageVerifiedDatabaseBackup in
 * an operator-provisioned private staging root. No external paths, symlinks,
 * plaintext or currently running/valid ten-minute slots. */
export async function sweepExpiredRestoreStages(root:string,now=Date.now()){
    if(!isAbsolute(root))throw new Error('Restore stage root unavailable');
    const rootStat=await lstat(root);
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||(rootStat.mode&0o077)!==0)throw new Error('Restore stage root unavailable');
    for(const item of await readdir(root,{withFileTypes:true})){
        if(!item.isDirectory()||!/^mrnode-backup-upload-[a-zA-Z0-9]{6}$/.test(item.name))continue;
        const path=join(root,item.name);
        const state=await lstat(path).catch(()=>null);
        if(state?.isDirectory()&&!state.isSymbolicLink()&&now-state.mtimeMs>12*60*1000)await rm(path,{recursive:true,force:true});
    }
}

/** Only the independent staging service, scoped HTTPS, with a read-only view
 * of issued/claimed tickets and trusted backup archive signer. No owner key,
 * plaintext dump, database creation or registry writes. Staged bytes remain
 * encrypted in a private directory; expiry discards the file. */
export function createRestoreStageOperator(input:{
    installationId:string;
    callerToken:string;
    stagingRoot:string;
    trustedArchiveSigner:KeyObject;
    proofPrivateKey:string;
    readClaim(claim:UploadClaim):Promise<{expiresAt:string}|null>;
}){
    const installationId=uuid.parse(input.installationId);
    if(!tokenPattern.test(input.callerToken)||!isAbsolute(input.stagingRoot)||
        input.trustedArchiveSigner.type!=='public'||input.trustedArchiveSigner.asymmetricKeyType!=='ed25519')
        throw new Error('Restore stage configuration invalid');
    const key=createPrivateKey(input.proofPrivateKey);
    if(key.asymmetricKeyType!=='ed25519'||createPublicKey(key).equals(input.trustedArchiveSigner))throw new Error('Restore stage configuration invalid');
    const expected=Buffer.from('Bearer '+input.callerToken);
    const slots=new Map<string,{file:VerifiedEncryptedBackup;timer:ReturnType<typeof setTimeout>}>();
    let running=false,closed=false;
    const shutdown=new AbortController();
    const sweep=()=>sweepExpiredRestoreStages(input.stagingRoot);
    const sweepTimer=setInterval(()=>{void sweep().catch(()=>{});},60000);sweepTimer.unref();
    async function discard(receiptId:string){
        const slot=slots.get(receiptId);
        if(!slot)return;
        slots.delete(receiptId);clearTimeout(slot.timer);await slot.file.release();
    }
    return {
        async handle(request:Request):Promise<Response>{
            let file:VerifiedEncryptedBackup|undefined,retained=false,claimedSlot=false;
            try{
                const u=new URL(request.url),actual=Buffer.from(request.headers.get('authorization')??'');
                if(u.protocol!=='https:'||u.search||request.method!=='POST'||![stagePath,discardPath].includes(u.pathname))return deny(404);
                if(actual.length!==expected.length||!timingSafeEqual(actual,expected))return deny(403);
                const parsed=claimSchema.safeParse({receiptId:request.headers.get('x-mrnode-receipt'),
                    catalogRevision:Number(request.headers.get('x-mrnode-revision'))});
                const rawRevision=request.headers.get('x-mrnode-revision');
                if(!parsed.success||rawRevision===null||!/^\d{1,10}$/.test(rawRevision))return deny(400);
                const claim=parsed.data;
                if(u.pathname===discardPath){await discard(claim.receiptId);return deny(204);}
                const rawLength=request.headers.get('content-length'),length=Number(rawLength);
                if(!rawLength||!/^\d{1,9}$/.test(rawLength)||!Number.isSafeInteger(length)||length<=72||length>256*1024*1024||
                    request.headers.get('content-type')!=='application/octet-stream'||!request.body)return deny(400);
                if(closed||running||slots.size!==0)return deny(409);
                running=true;claimedSlot=true;
                await sweep();
                const receipt=await input.readClaim(claim),expire=receipt?Date.parse(receipt.expiresAt):NaN;
                if(!Number.isFinite(expire)||expire<=Date.now()||expire-Date.now()>10*60*1000)return deny(409);
                const signal=AbortSignal.any([request.signal,shutdown.signal,AbortSignal.timeout(Math.min(120000,expire-Date.now()))]);
                file=await stageVerifiedDatabaseBackup(Readable.fromWeb(request.body as import('node:stream/web').ReadableStream<Uint8Array>),{
                    trustedSigner:input.trustedArchiveSigner,stagingRoot:input.stagingRoot,maxBytes:length,signal,
                });
                if(signal.aborted||file.bytes!==length||Date.now()>=expire||!(await input.readClaim(claim)))return deny(409);
                const proof={receiptId:claim.receiptId,ciphertextSha256:file.ciphertextSha256,archiveBytes:file.bytes};
                const expiresAt=Math.min(expire,Date.now()+15000);
                const signature=sign(null,signatureBytes(installationId,claim,proof,expiresAt),key).toString('base64');
                const timer=setTimeout(()=>{void discard(claim.receiptId).catch(()=>{});},Math.max(1,expire-Date.now()));
                timer.unref();slots.set(claim.receiptId,{file,timer});retained=true;
                return Response.json({installationId,claim,proof,expiresAt,signature},{headers});
            }catch{return deny(400);}
            finally{
                if(claimedSlot)running=false;
                if(file&&!retained)await file.release().catch(()=>{});
            }
        },
        /** Shutdown cleanup. No path/bytes are offered through public HTTP. */
        async close(){closed=true;shutdown.abort();clearInterval(sweepTimer);await Promise.allSettled([...slots.keys()].map(discard));},
    };
}

/** Scoped streaming transport from runtime after durable owner ticket claim.
 * No recovery key or plaintext. Only a signed stage receipt is accepted.
 * The operator's file is retained at most until the independent ticket expiry. */
export function createRestoreStageClient(input:{
    installationId:string;
    operatorOrigin:string;
    callerToken:string;
    operatorPublicKey:string;
    fetchImpl?:typeof fetch;
}){
    const installationId=uuid.parse(input.installationId);
    const origin=new URL(input.operatorOrigin);
    if(origin.protocol!=='https:'||origin.origin!==input.operatorOrigin||origin.username||origin.password||!tokenPattern.test(input.callerToken))
        throw new Error('Restore stage configuration invalid');
    const key=createPublicKey(input.operatorPublicKey);
    if(key.asymmetricKeyType!=='ed25519')throw new Error('Restore stage configuration invalid');
    const fetcher=input.fetchImpl??fetch;
    const baseHeaders=(claim:UploadClaim)=>({Authorization:'Bearer '+input.callerToken,'X-MRNode-Receipt':claim.receiptId,'X-MRNode-Revision':String(claim.catalogRevision)});
    const discard=async(claim:UploadClaim)=>{
        try{await fetcher(origin.origin+discardPath,{method:'POST',headers:baseHeaders(claim),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000)});}catch{}
    };
    return async(claim:UploadClaim,body:ReadableStream<Uint8Array>,length:number,signal:AbortSignal)=>{
        try{
            if(!claimSchema.safeParse(claim).success||signal.aborted||!Number.isSafeInteger(length)||length<=72||length>256*1024*1024)return null;
            const response=await fetcher(origin.origin+stagePath,{method:'POST',redirect:'error',cache:'no-store',
                headers:{...baseHeaders(claim),'Content-Length':String(length),'Content-Type':'application/octet-stream'},
                body,duplex:'half',signal:AbortSignal.any([signal,AbortSignal.timeout(125000)])} as RequestInit&{duplex:'half'});
            if(response.status!==200||signal.aborted){await discard(claim);return null;}
            // Signed receipt is compact. Bound the response while reading.
            const reader=response.body?.getReader();
            if(!reader){await discard(claim);return null;}
            let size=0;const chunks:Uint8Array[]=[];
            try{for(;;){const n=await reader.read();if(n.done)break;size+=n.value.byteLength;if(size>4096){await reader.cancel();await discard(claim);return null;}chunks.push(n.value);}}
            finally{reader.releaseLock();}
            const parsed=receiptSchema.safeParse(JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks))));
            if(!parsed.success||signal.aborted){await discard(claim);return null;}
            const r=parsed.data,now=Date.now(),signature=Buffer.from(r.signature,'base64');
            if(r.installationId!==installationId||r.claim.receiptId!==claim.receiptId||r.claim.catalogRevision!==claim.catalogRevision||
                r.proof.receiptId!==claim.receiptId||r.proof.archiveBytes!==length||r.expiresAt<=now||r.expiresAt-now>15000||
                signature.toString('base64')!==r.signature||!verify(null,signatureBytes(installationId,r.claim,r.proof,r.expiresAt),key,signature)){
                await discard(claim);return null;
            }
            return {proof:r.proof,discard:()=>discard(claim)};
        }catch{await discard(claim);return null;}
    };
}
