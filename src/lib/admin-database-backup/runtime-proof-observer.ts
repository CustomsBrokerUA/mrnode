import 'server-only';
import {randomBytes} from 'node:crypto';
import {bodyJson} from './restore-plan-transport';
import {recoveryPrivateReadyPath,recoveryProofPath,validRecoveryProofToken,verifyRuntimePhysicalProof,type RuntimeProof,type SignedRuntimeProof} from './runtime-proof-shared';
import {runtimeBindingForNonce} from './runtime-launch-gate';
import {renderFreeHibernateProviderId} from './runtime-bootstrap';
export type RuntimeProofExpected=Omit<RuntimeProof,'version'|'workerCount'|'nonce'|'issuedAtMs'|'databaseBinding'> & {deploymentId:string;runtimeDatabaseUrl:string};
type ProviderObservation={serviceId:string;deploymentId:string;commit:string;live:boolean;noCompetingDeployment:boolean;checkedAtMs:number;
 instances:ReadonlyArray<{id:string;ready:boolean;createdAtMs:number}>;instanceIdentityMode?:'render-free-hibernate'};
type ObserverConfig={
 origin:string;authorizationToken:string;signingKey:string;
 observeProvider(expected:Pick<RuntimeProofExpected,'serviceId'|'deploymentId'|'databaseId'>,signal:AbortSignal):Promise<ProviderObservation|null>;
 fetchImpl?:typeof fetch;now?:()=>number;
};
export type RuntimePrivateReadyExpected=Omit<RuntimeProofExpected,'processNonce'>;
function createProofReader(input:ObserverConfig,privateStage:boolean){
 const origin=new URL(input.origin);
 if(origin.protocol!=='https:'||origin.origin!==input.origin||origin.username||origin.password||
   !validRecoveryProofToken(input.authorizationToken)||input.authorizationToken===input.signingKey||!/^[a-f0-9]{64}$/.test(input.signingKey))throw new Error('Recovery proof observer configuration invalid');
 const fetcher=input.fetchImpl??fetch,now=input.now??Date.now;
 const providerMatches=(p:ProviderObservation|null,e:RuntimePrivateReadyExpected)=>{
  const observedAt=now();
  if(!p||p.serviceId!==e.serviceId||p.deploymentId!==e.deploymentId||p.commit!==e.commit||p.live!==true||p.noCompetingDeployment!==true||
     !Number.isSafeInteger(p.checkedAtMs)||p.checkedAtMs>observedAt||observedAt-p.checkedAtMs>15000||
     p.instances.length!==1||p.instances[0].ready!==true||!Number.isSafeInteger(p.instances[0].createdAtMs)||p.instances[0].createdAtMs>observedAt)return false;
  return p.instances[0].id===e.instanceId||
    (p.instanceIdentityMode==='render-free-hibernate'&&p.instances[0].id===renderFreeHibernateProviderId(e.serviceId,e.instanceId));
 };
 return async(expected:RuntimePrivateReadyExpected&{processNonce?:string},signal:AbortSignal):Promise<SignedRuntimeProof|null>=>{
  try{
   if(signal.aborted||(!privateStage&&!/^[a-f0-9]{64}$/.test(expected.processNonce??''))||!expected.runtimeDatabaseUrl)return null;
   const deadline=AbortSignal.any([signal,AbortSignal.timeout(12000)]);
   const scope={serviceId:expected.serviceId,deploymentId:expected.deploymentId,databaseId:expected.databaseId};
   const before=await input.observeProvider(scope,deadline);
   if(!providerMatches(before,expected)||deadline.aborted)return null;
   const nonce=randomBytes(32).toString('hex');
   const r=await fetcher(origin.origin+(privateStage?recoveryPrivateReadyPath:recoveryProofPath)+'?nonce='+nonce,{method:'GET',headers:{Authorization:'Bearer '+input.authorizationToken},
     cache:'no-store',redirect:'error',signal:deadline});
   if(r.status!==200||r.redirected||deadline.aborted||!r.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return null;
   const value=await bodyJson(r.body,deadline,4096);
   const processNonce=privateStage?(value as Partial<SignedRuntimeProof>|null)?.processNonce:expected.processNonce;
   if(typeof processNonce!=='string'||!/^[a-f0-9]{64}$/.test(processNonce))return null;
   const exact={nonce,processNonce,serviceId:expected.serviceId,instanceId:expected.instanceId,
     commit:expected.commit,databaseId:expected.databaseId,database:expected.database,cluster:expected.cluster,role:expected.role,
     databaseBinding:runtimeBindingForNonce(nonce,expected.runtimeDatabaseUrl)};
   if(deadline.aborted||!verifyRuntimePhysicalProof(value,exact,input.signingKey,now()))return null;
   const after=await input.observeProvider(scope,deadline);
   if(!providerMatches(after,expected)||deadline.aborted||after!.instances[0].id!==before!.instances[0].id||
     after!.instances[0].createdAtMs!==before!.instances[0].createdAtMs||after!.instanceIdentityMode!==before!.instanceIdentityMode||
     !verifyRuntimePhysicalProof(value,exact,input.signingKey,now()))return null;
   return value as SignedRuntimeProof;
  }catch{return null;}
 };
}
/** Before TRAFFIC, only an authenticated proof from the fixed private-ready alias. */
export function createRuntimePrivateReadyObserver(input:ObserverConfig){
 const read=createProofReader(input,true);
 return (expected:RuntimePrivateReadyExpected,signal:AbortSignal)=>read(expected,signal);
}
/** After TRAFFIC, fresh proof matches the retained private-ready nonce. */
export function createRuntimeProofObserver(input:ObserverConfig){
 const read=createProofReader(input,false);
 return (expected:RuntimeProofExpected,signal:AbortSignal)=>read(expected,signal);
}
