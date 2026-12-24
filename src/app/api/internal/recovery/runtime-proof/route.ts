import {parseRecoveryProofConfig,authorizedRecoveryProofRequest,makeRuntimeProof,type PhysicalIdentity} from '@/lib/admin-database-backup/runtime-proof-shared';
import {observedRecoveryWorkerState} from '@/lib/admin-database-backup/runtime-proof-worker-state';
import {runtimeBindingForNonce} from '@/lib/admin-database-backup/runtime-launch-gate';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const unavailable=()=>new Response(null,{status:404,headers});
/** No user sessions, records, mutation or traffic authority. */
export async function GET(req:Request){
 try{
  const config=parseRecoveryProofConfig(process.env);
  if(!config)return unavailable();
  const nonce=authorizedRecoveryProofRequest(req,config),marker=observedRecoveryWorkerState();
  if(!nonce||!marker)return unavailable();
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(7000)]);
  const {db}=await import('@/lib/db');
  if(signal.aborted)return unavailable();
  const [actual]=await db.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;
   await tx.$executeRaw`SET LOCAL statement_timeout='4s'`;
   return tx.$queryRaw<PhysicalIdentity[]>`
    SELECT current_database() AS database,(SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS cluster,current_user::text AS role,
       NOT(a.rolsuper OR a.rolcreatedb OR a.rolcreaterole OR a.rolreplication OR a.rolbypassrls)
          AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=a.oid) AS ordinary,
       COALESCE((SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),false) AS ssl,
       current_setting('transaction_read_only')='on' AS "readOnly"
    FROM pg_roles a WHERE a.rolname=current_user`;
  },{timeout:5000,maxWait:1500});
  if(signal.aborted||!actual||observedRecoveryWorkerState()!==marker)return unavailable();
  const signed=makeRuntimeProof({config,nonce,observed:actual,processNonce:marker.processNonce,now:Date.now(),databaseBinding:runtimeBindingForNonce(nonce,config.databaseUrl)});
  return signed?Response.json(signed,{headers}):unavailable();
 }catch{return unavailable();}
}
