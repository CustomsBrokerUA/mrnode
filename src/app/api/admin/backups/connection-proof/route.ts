import {db} from '@/lib/db';
import {staticBackupConfig} from '@/lib/simple-database-backup/config';
import {signConnectionProof,tokenMatches} from '@/lib/database-management/connection-proof.mjs';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const startup=process.env.DATABASE_URL;
const reply=(status:number,data:object)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
export async function GET(req:Request){
    if(process.env.MRNODE_LOCAL_DATABASE_MANAGER!=='1'||!tokenMatches(process.env.MRNODE_MANAGER_PROBE_TOKEN,req.headers.get('X-MRNode-Probe')))return reply(404,{status:'unavailable'});
    const config=staticBackupConfig(process.env,startup),challenge=req.headers.get('X-MRNode-Challenge');
    if(!config||!challenge||!/^[a-f0-9]{64}$/.test(challenge))return reply(400,{status:'unavailable'});
    try{
        const rows=await db.$queryRaw<Array<{name:string;oid:string;role:string}>>`SELECT current_database() AS name,oid::text AS oid,current_user AS role FROM pg_database WHERE datname=current_database()`;
        if(rows.length!==1||rows[0].name!==config.database||rows[0].role!==config.sourceRole)return reply(503,{status:'unavailable'});
        return reply(200,signConnectionProof({...rows[0],commit:process.env.RENDER_GIT_COMMIT},challenge,config.exportConfig.signingKey));
    }catch{return reply(503,{status:'unavailable'});}
}
