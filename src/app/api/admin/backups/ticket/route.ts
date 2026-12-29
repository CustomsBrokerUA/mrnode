import { currentSimpleBackupOwner, claimOwnerBackupOperation, checkSimpleBackupOwnerPassword } from '@/lib/simple-database-backup/runtime';
import { staticBackupConfig } from '@/lib/simple-database-backup/config';
import { issueTicket,validIntent } from '@/lib/database-management/tickets.mjs';
import { db } from '@/lib/db';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const reply=(status:number,data:object)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const startup=process.env.DATABASE_URL;

export async function POST(request:Request){
    // Disabled until the owner explicitly configures and validates the local operator.
    if(process.env.MRNODE_LOCAL_DATABASE_MANAGER!=='1')return reply(404,{status:'unavailable'});
    const cfg=staticBackupConfig(process.env,startup);
    if(!cfg||request.headers.get('origin')!==cfg.origin||(request.headers.has('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin'))return reply(403,{status:'unavailable'});
    let lease:Awaited<ReturnType<typeof claimOwnerBackupOperation>>|undefined;
    try{
        const owner=await currentSimpleBackupOwner();
        if(!owner)return reply(403,{status:'unavailable'});
        if(!request.body||request.headers.get('content-type')?.split(';')[0]!=='application/json')return reply(400,{status:'invalid'});
        const reader=request.body.getReader(),chunks:Uint8Array[]=[];let size=0;
        const signal=AbortSignal.any([request.signal,AbortSignal.timeout(8000)]);
        const stop=()=>void reader.cancel().catch(()=>{});
        signal.addEventListener('abort',stop,{once:true});
        try{
            while(!signal.aborted){const v=await reader.read();if(v.done)break;size+=v.value.length;if(size>4096){stop();return reply(400,{status:'invalid'});}chunks.push(v.value);}
        }finally{signal.removeEventListener('abort',stop);reader.releaseLock();}
        if(signal.aborted)return reply(400,{status:'invalid'});
        const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
        if(Object.keys(body).sort().join(',')!=='intent,password'||!validIntent(body.intent)||typeof body.password!=='string'||!body.password||Buffer.byteLength(body.password)>72)return reply(400,{status:'invalid'});
        lease=await claimOwnerBackupOperation(owner);
        if(!lease.admitted)return reply(lease.status,{status:'unavailable'});
        if(!await checkSimpleBackupOwnerPassword(owner,body.password))return reply(403,{status:'unavailable'});
        const fresh=await currentSimpleBackupOwner();
        if(!fresh||fresh.id!==owner.id||fresh.email!==owner.email||fresh.sessionVersion!==owner.sessionVersion)return reply(403,{status:'unavailable'});
        const rows=await db.$queryRaw<Array<{name:string;oid:string;role:string}>>`SELECT current_database() AS name, oid::text AS oid, current_user AS role FROM pg_database WHERE datname=current_database()`;
        const source=rows[0];
        if(rows.length!==1||source.name!==cfg.database||source.role!==cfg.sourceRole||request.signal.aborted)return reply(503,{status:'unavailable'});
        return reply(200,issueTicket({intent:body.intent,owner,source,key:cfg.exportConfig.signingKey}));
    }catch{return reply(503,{status:'unavailable'});}
    finally{if(lease?.admitted)await lease.release().catch(()=>{});}
}
