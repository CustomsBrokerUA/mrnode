import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer,request,type Server} from 'node:http';
import {once} from 'node:events';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGuardedRuntimeSupervisor} from '../../../src/lib/admin-database-backup/guarded-runtime-supervisor';
import {runtimeBootstrapPermitBytes,type BootstrapRequest} from '../../../src/lib/admin-database-backup/runtime-bootstrap';
import {createRuntimeOpenCoordinator} from '../../../src/lib/admin-database-backup/runtime-open-coordinator';
import {createRuntimeOpenClient,createRuntimeOpenHandler} from '../../../src/lib/admin-database-backup/runtime-open-transport';
import {createRuntimePrivateReadyObserver,createRuntimeProofObserver} from '../../../src/lib/admin-database-backup/runtime-proof-observer';
import {recoveryProofPath,recoveryPrivateReadyPath} from '../../../src/lib/admin-database-backup/runtime-proof-shared';
import type {RecoveryLaunchChallenge} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
const installationId='10000000-0000-4000-8000-000000000001',operationId='10000000-0000-4000-8000-000000000002',claimId='10000000-0000-4000-8000-000000000003';
const serviceId='srv-invented',instanceId='srv-invented-local',databaseId='target',deploymentId='dep-invented',artifact='a'.repeat(40),revision=6;
const bearer='p'.repeat(48),signingKey='b'.repeat(64),host='runtime.example.invalid',operatorOrigin='https://operator.example.invalid';
const physical={database:'synthetic',cluster:'123456789123456789',role:'synthetic_user'};
const url='postgresql://synthetic_user:invented@db.example.invalid/synthetic?sslmode=require&sslaccept=strict';
const env={NODE_ENV:'test' as const,RENDER:'true',MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED:'1',MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS:'1',
 MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN:bearer,MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY:signingKey,MRNODE_RECOVERY_BOOTSTRAP_TOKEN:'d'.repeat(64),
 RENDER_SERVICE_ID:serviceId,RENDER_INSTANCE_ID:instanceId,RENDER_GIT_COMMIT:artifact,MRNODE_DATABASE_BACKUP_ENTRY_ID:databaseId,MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER:physical.cluster,DATABASE_URL:url};
const key=generateKeyPairSync('ed25519'),pub=key.publicKey.export({type:'spki',format:'pem'}).toString(),priv=key.privateKey.export({format:'pem',type:'pkcs8'}).toString();
const listen=async(s:Server)=>{s.listen(0,'127.0.0.1');await once(s,'listening');return (s.address() as {port:number}).port;};
const close=async(s:Server)=>{s.closeAllConnections();await new Promise<void>(resolve=>s.close(()=>resolve()));};
const httpCall=(port:number,path:string,method='GET',auth?:string,signal?:AbortSignal)=>new Promise<Response>((resolve,reject)=>{
 const req=request({host:'127.0.0.1',port,path,method,headers:{host,...(auth?{authorization:auth}:{})},signal},res=>{let body='';res.on('data',x=>body+=x);res.on('end',()=>resolve(new Response(body,{status:res.statusCode,headers:{'Content-Type':String(res.headers['content-type']??'text/plain')}})));});req.on('error',reject);req.end();
});
const fakeChild=`
const {createServer}=require('node:http'),{randomBytes,createHash,createHmac}=require('node:crypto');
const env=process.env,processNonce=randomBytes(32).toString('hex');
const port=Number(process.argv[process.argv.indexOf('--port')+1]),db=new URL(env.DATABASE_URL);
createServer((q,r)=>{
 const u=new URL(q.url,'http://localhost');
 if(u.pathname!=='/api/internal/recovery/runtime-proof'){r.writeHead(200);r.end('synthetic app');return;}
 if(q.method!=='GET'||q.headers.authorization!=='Bearer '+env.MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN||!/^\\?nonce=[a-f0-9]{64}$/.test(u.search)){r.writeHead(404);r.end();return;}
 const nonce=u.searchParams.get('nonce'),issuedAtMs=Date.now(),serviceId=env.RENDER_SERVICE_ID,instanceId=env.RENDER_INSTANCE_ID,commit=env.RENDER_GIT_COMMIT,databaseId=env.MRNODE_DATABASE_BACKUP_ENTRY_ID,database=db.pathname.slice(1),cluster=env.MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER,role=db.username;
 const databaseBinding=createHash('sha256').update(JSON.stringify(['MRNODE_RECOVERY_LAUNCH_V1',nonce,env.DATABASE_URL])).digest('hex');
 const signature=createHmac('sha256',Buffer.from(env.MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY,'hex')).update(JSON.stringify(['MRNODE_RECOVERY_PHYSICAL_PROOF_V1',1,nonce,issuedAtMs,serviceId,instanceId,commit,databaseId,database,cluster,role,processNonce,0,databaseBinding])).digest('hex');
 r.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});r.end(JSON.stringify({version:1,nonce,issuedAtMs,serviceId,instanceId,commit,databaseId,database,cluster,role,processNonce,workerCount:0,databaseBinding,signature}));
}).listen(port,'127.0.0.1');`;
async function scenario(mode:'success'|'provider-change'|'commit-lost'|'wrong-db'){
 const directory=await mkdtemp(join(tmpdir(),'mrnode-supervisor-coordinator-'));const reserve=createServer();const localPort=await listen(reserve);await close(reserve);
 await mkdir(join(directory,'node_modules/next/dist/bin'),{recursive:true});await writeFile(join(directory,'package.json'),'{}');await writeFile(join(directory,'node_modules/next/dist/bin/next'),fakeChild);
 let publicPort=0,bootstrapRequest:BootstrapRequest|null=null,launchChallenge:RecoveryLaunchChallenge|null=null;
 let claims=0,opened=0,traffic=0,completion=0,privateProbes=0,finalProbes=0;
 const state={phase:'open-target',activeId:databaseId,originalId:'source',targetId:databaseId,revision,expectedWorkerCount:0};
 const claim={claimId,operationId,state,previousDeploymentId:deploymentId};
 const observation=()=>({databaseId,deploymentId,exclusiveDirectBinding:true,accessVerified:true,oldRuntimeClosed:true,targetRuntimeClosed:opened===0,targetRuntimeOpen:opened===1,privateRuntimeReady:true,trafficAdmitted:true as const,workerCount:0});
 const registry={read:async()=>null,verifyTargetAuthorizationAtOpen:async()=>true,verifyOriginalAuthorizationAtOpen:async()=>false,
  inspectSwitchStep:async()=>({operationId,state,claimed:claims>0}),claimSwitchStep:async()=>claims?null:(claims++,claim),
  reserveRuntimeLaunch:async(_id:string,c:RecoveryLaunchChallenge)=>launchChallenge?false:(launchChallenge={...c},true),
  reserveRuntimeTraffic:async()=>traffic?false:(traffic++,true),readOpenRuntimeClaim:async(c:RecoveryLaunchChallenge)=>launchChallenge?.nonce===c.nonce&&!completion?{...claim,trafficReserved:traffic>0}:null,
  completeRuntimeOpenClaim:async()=>{assert.equal((await httpCall(publicPort,'/dashboard')).status,503);completion++;return mode==='commit-lost'?null:{phase:'done'};}};
 const observerConfig={origin:'https://'+host,authorizationToken:bearer,signingKey,
  observeProvider:async()=>({serviceId,deploymentId,commit:artifact,live:true,noCompetingDeployment:true,checkedAtMs:Date.now(),instances:[{id:mode==='provider-change'&&finalProbes>0?'srv-invented-changed':instanceId,ready:true,createdAtMs:1}]}),
  fetchImpl:async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
   const u=new URL(String(input));assert.equal(u.hostname,host);
   if(u.pathname===recoveryPrivateReadyPath){privateProbes++;assert.equal((await httpCall(publicPort,recoveryProofPath+u.search,'GET',bearer)).status,503);}
   else{assert.equal(u.pathname,recoveryProofPath);finalProbes++;assert.equal((await httpCall(publicPort,recoveryPrivateReadyPath+u.search,'GET',bearer)).status,503);}
   assert.equal((await httpCall(publicPort,'/dashboard')).status,503);return httpCall(publicPort,u.pathname+u.search,'GET',(init?.headers as Record<string,string>).Authorization,init?.signal??undefined);
  }};
 const coordinator=createRuntimeOpenCoordinator({bootstrap:{readBound:async q=>bootstrapRequest&&q.token===bootstrapRequest.token&&q.nonce===bootstrapRequest.nonce?{deploymentId,databaseId,operationId,phase:'open-target',instanceId,revision}:null},registry:registry as any,operatorPrivateKey:priv,expectedRuntimeUrl:async()=>url,
   observeBeforeLaunch:async()=>observation(),openExactRuntimeRole:async()=>{opened++;},observePrivateReady:async()=>observation(),observeTrafficAdmitted:async()=>observation(),
   expectedPhysicalIdentity:async()=>physical,observePrivateProof:createRuntimePrivateReadyObserver(observerConfig),observeRuntimeProof:createRuntimeProofObserver(observerConfig)});
 const timing={serverMutationMs:120000,clientMutationMs:125000},handler=createRuntimeOpenHandler(coordinator,{timing}),client=createRuntimeOpenClient({operatorOrigin,timing,fetchImpl:async(input,init)=>handler(new Request(input,init))});
 const sup=createGuardedRuntimeSupervisor({runtimeEnv:env,installationId,appDirectory:directory,localPort,publicHost:host,publicProtocol:'https',operatorOrigin,operatorPublicKey:pub,pollIntervalMs:50,openClient:client,
   bootstrapClient:async q=>{bootstrapRequest=q;const b={installationId,operationId,deploymentId,databaseId:mode==='wrong-db'?'foreign':databaseId,instanceId,nonce:q.nonce,databaseBinding:q.databaseBinding,launchRevision:revision,expiresAt:Date.now()+10000};
     return {...b,signature:sign(null,runtimeBootstrapPermitBytes(b),key.privateKey).toString('base64')};},
   verifyPrivateReadiness:async()=>{try{return (await fetch('http://127.0.0.1:'+localPort+'/health',{signal:AbortSignal.timeout(500)})).ok;}catch{return false;}}});
 publicPort=await listen(sup.server);
 try{
  assert.equal(await sup.start(),mode==='success');
  if(mode==='wrong-db'){assert.equal(claims,0);assert.equal(opened,0);assert.equal((await httpCall(publicPort,'/dashboard')).status,503);return;}
  assert.equal(privateProbes,2);assert.equal(finalProbes,1);assert.equal(claims,1);assert.equal(opened,1);assert.equal(traffic,1);
  assert.equal(completion,mode==='provider-change'?0:1);assert.equal((await httpCall(publicPort,'/dashboard')).status,mode==='success'?200:503);assert.equal(await sup.start(),false);
 }finally{sup.stop();await close(sup.server);await rm(directory,{recursive:true,force:true});}
}
test('loopback supervisor, actual coordinator and signed synthetic child success only after durable confirmation',()=>scenario('success'));
test('combined loopback denies changed provider',()=>scenario('provider-change'));
test('combined loopback denies lost commit response',()=>scenario('commit-lost'));
test('wrong bound database never launches',()=>scenario('wrong-db'));
