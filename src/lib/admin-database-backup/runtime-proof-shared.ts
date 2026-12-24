import 'server-only';
import {createHash,createHmac,timingSafeEqual} from 'node:crypto';
export const recoveryProofPath='/api/internal/recovery/runtime-proof';
export const recoveryPrivateReadyPath='/__mrnode_recovery_private_ready';
const hex=/^[a-f0-9]{64}$/;
const id=/^[A-Za-z0-9_-]{1,128}$/;
const rolePattern=/^[a-z][a-z0-9_]{2,62}$/;
const dbPattern=/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/;
const clusterPattern=/^[0-9]{1,20}$/;
export const validRecoveryProofToken=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_-]{40,128}$/.test(value);
const equal=(a:string,b:string)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
export type PhysicalIdentity={database:string;cluster:string;role:string;ordinary:boolean;ssl:boolean;readOnly:boolean};
export type ProofConfig={authorizationToken:string;signingKey:string;databaseUrl:string;database:string;cluster:string;role:string;serviceId:string;instanceId:string;commit:string;databaseId:string};
/** Default off. Only captured process settings; independent operator verifies provider identity. */
export function parseRecoveryProofConfig(env:Readonly<Record<string,string|undefined>>):ProofConfig|null{
 try{
  if(env.MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED!=='1'||env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS!=='1')return null;
  const authorizationToken=env.MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN,signingKey=env.MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY;
  const serviceId=env.RENDER_SERVICE_ID,instanceId=env.RENDER_INSTANCE_ID,commit=env.RENDER_GIT_COMMIT,databaseId=env.MRNODE_DATABASE_BACKUP_ENTRY_ID;
  const databaseUrl=env.DATABASE_URL,cluster=env.MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER;
  if(!validRecoveryProofToken(authorizationToken)||!signingKey||!hex.test(signingKey)||equal(authorizationToken,signingKey)||
    !serviceId||!/^srv-[a-z0-9]+$/.test(serviceId)||!instanceId||!id.test(instanceId)||!instanceId.startsWith(serviceId+'-')||
    !commit||!(/^[a-f0-9]{40}$/.test(commit))||!databaseId||!id.test(databaseId)||!databaseUrl||!cluster||!clusterPattern.test(cluster))return null;
  const u=new URL(databaseUrl),database=decodeURIComponent(u.pathname.slice(1)),role=decodeURIComponent(u.username);
  if(!['postgresql:','postgres:'].includes(u.protocol)||!u.hostname||!u.password||u.hash||!dbPattern.test(database)||!rolePattern.test(role)||
    u.searchParams.get('sslmode')!=='require'||u.searchParams.get('sslaccept')!=='strict'||(u.searchParams.get('schema')??'public')!=='public'||
    [...u.searchParams.keys()].some(k=>!['sslmode','sslaccept','sslcert','schema','connection_limit','connect_timeout','pool_timeout'].includes(k)||u.searchParams.getAll(k).length!==1))return null;
  return {authorizationToken,signingKey,databaseUrl,database,cluster,role,serviceId,instanceId,commit,databaseId};
 }catch{return null;}
}
export type RuntimeProof={version:1;nonce:string;issuedAtMs:number;serviceId:string;instanceId:string;commit:string;databaseId:string;database:string;cluster:string;role:string;processNonce:string;workerCount:0;databaseBinding:string};
const proofBytes=(p:RuntimeProof)=>JSON.stringify(['MRNODE_RECOVERY_PHYSICAL_PROOF_V1',p.version,p.nonce,p.issuedAtMs,p.serviceId,p.instanceId,p.commit,p.databaseId,p.database,p.cluster,p.role,p.processNonce,p.workerCount,p.databaseBinding]);
const sign=(p:RuntimeProof,key:string)=>createHmac('sha256',Buffer.from(key,'hex')).update(proofBytes(p)).digest('hex');
export type SignedRuntimeProof=RuntimeProof&{signature:string};
export function makeRuntimeProof(input:{config:ProofConfig;nonce:string;observed:PhysicalIdentity;processNonce:string;now:number;databaseBinding:string}):SignedRuntimeProof|null{
 const {config:c,observed:o}=input;
 if(!hex.test(input.nonce)||!hex.test(input.processNonce)||!hex.test(input.databaseBinding)||!Number.isSafeInteger(input.now)||
   o.database!==c.database||o.cluster!==c.cluster||o.role!==c.role||o.ssl!==true||o.ordinary!==true||o.readOnly!==true)return null;
 const p:RuntimeProof={version:1,nonce:input.nonce,issuedAtMs:input.now,serviceId:c.serviceId,instanceId:c.instanceId,commit:c.commit,databaseId:c.databaseId,
   database:o.database,cluster:o.cluster,role:o.role,processNonce:input.processNonce,workerCount:0,databaseBinding:input.databaseBinding};
 return {...p,signature:sign(p,c.signingKey)};
}
/** Expected comes from independent current provider/catalog and retained private-ready nonce. */
export function verifyRuntimePhysicalProof(value:unknown,expected:Omit<RuntimeProof,'issuedAtMs'|'version'|'workerCount'>,key:string,now:number,maxAgeMs=15_000):boolean{
 try{
  if(!value||typeof value!=='object'||!hex.test(key)||!Number.isSafeInteger(now)||!Number.isSafeInteger(maxAgeMs)||maxAgeMs<1||maxAgeMs>30_000)return false;
  const p=value as SignedRuntimeProof;
  if(Object.keys(p).sort().join(',')!==['version','nonce','issuedAtMs','serviceId','instanceId','commit','databaseId','database','cluster','role','processNonce','workerCount','databaseBinding','signature'].sort().join(',')||
    p.version!==1||p.workerCount!==0||!Number.isSafeInteger(p.issuedAtMs)||p.issuedAtMs>now||now-p.issuedAtMs>maxAgeMs||
    !hex.test(p.signature)||!hex.test(p.nonce)||!hex.test(p.processNonce)||!hex.test(p.databaseBinding))return false;
  for(const field of ['nonce','serviceId','instanceId','commit','databaseId','database','cluster','role','processNonce','databaseBinding'] as const){
   if(typeof expected[field]!=='string'||!expected[field]||p[field]!==expected[field])return false;
  }
  return equal(p.signature,sign(p,key));
 }catch{return false;}
}
export function authorizedRecoveryProofRequest(req:Request,config:ProofConfig):string|null{
 try{
  const u=new URL(req.url);
  if(req.method!=='GET'||req.signal.aborted||req.body!==null||u.pathname!==recoveryProofPath||
    !/^\?nonce=[a-f0-9]{64}$/.test(u.search)||!equal(req.headers.get('authorization')??'', 'Bearer '+config.authorizationToken))return null;
  return u.search.slice(7);
 }catch{return null;}
}
