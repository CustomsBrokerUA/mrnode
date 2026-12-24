import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generateKeyPairSync} from 'node:crypto';
import {createRuntimeOpenCoordinator} from '../../../src/lib/admin-database-backup/runtime-open-coordinator';
import {createRuntimeOpenClient,createRuntimeOpenHandler} from '../../../src/lib/admin-database-backup/runtime-open-transport';
import {runtimeBindingForNonce} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
import {createRuntimePrivateReadyObserver,createRuntimeProofObserver} from '../../../src/lib/admin-database-backup/runtime-proof-observer';
import {makeRuntimeProof,recoveryProofPath,recoveryPrivateReadyPath,type ProofConfig} from '../../../src/lib/admin-database-backup/runtime-proof-shared';
import {createPostgresRuntimeOpening,createEmergencyPostgresRuntimeOpening} from '../../../src/lib/admin-database-backup/postgres-runtime-fence';
const installationId='10000000-0000-4000-8000-000000000001',operationId='10000000-0000-4000-8000-000000000002',claimId='10000000-0000-4000-8000-000000000003';
const url='postgresql://invented_role:invented@db.example.invalid/demo?sslmode=require&sslaccept=strict',operatorOrigin='https://operator.example.invalid';
const serviceId='srv-invented',instanceId='srv-invented-abcde',deploymentId='dep-invented',databaseId='target',revision=6,nonce='1'.repeat(64),processNonce='2'.repeat(64);
const key=generateKeyPairSync('ed25519'),operatorPrivateKey=key.privateKey.export({type:'pkcs8',format:'pem'}).toString();
const challenge={installationId,operationId,revision,deploymentId,databaseId,nonce,databaseBinding:runtimeBindingForNonce(nonce,url)};
const bootstrap={installationId,operationId,serviceId,instanceId,artifact:'a'.repeat(40),token:'b'.repeat(64),nonce:'c'.repeat(64),databaseBinding:runtimeBindingForNonce('c'.repeat(64),url)};
const waiting={challenge,bootstrap},bound={...challenge,phase:'open-target',instanceId};
const physical={database:'demo',cluster:'123456789',role:'invented_role'};
const cfg:ProofConfig={...physical,databaseUrl:url,authorizationToken:'t'.repeat(48),signingKey:'d'.repeat(64),serviceId,instanceId,commit:bootstrap.artifact,databaseId};
type Mode='ok'|'abort-launch-reservation'|'abort-traffic-reservation'|'change-private-nonce'|'change-final-nonce'|'changed-provider'|'changed-fence'|'changed-authority'|'abort-proof'|'failing-commit'|'denied-final'|'missing-physical'|'bad-hmac'|'wrong-physical'|'stale-proof';
function fixture(mode:Mode='ok'){
 const ac=new AbortController();let allowed=true,claims=0,launch=0,opened=0,traffic=0,complete=0,completeAttempts=0,privateReads=0,finalReads=0,finalObservations=0;
 const state={phase:'open-target',originalId:'source',targetId:databaseId,activeId:databaseId,revision,expectedWorkerCount:0};
 const claim={claimId,previousDeploymentId:deploymentId,operationId,state};
 const observation=()=>({databaseId,deploymentId,exclusiveDirectBinding:true,accessVerified:true,oldRuntimeClosed:true,targetRuntimeClosed:opened===0,targetRuntimeOpen:opened===1,privateRuntimeReady:true,trafficAdmitted:true as const,workerCount:0});
 const registry={
   verifyTargetAuthorizationAtOpen:async()=>allowed,verifyOriginalAuthorizationAtOpen:async()=>false,read:async()=>null,
   inspectSwitchStep:async()=>({operationId,state,claimed:claims>0}),claimSwitchStep:async()=>claims?null:(claims++,claim),
   reserveRuntimeLaunch:async()=>{if(launch)return false;launch++;if(mode==='abort-launch-reservation')ac.abort();return true;},
   reserveRuntimeTraffic:async()=>{if(traffic)return false;traffic++;if(mode==='abort-traffic-reservation')ac.abort();return true;},
   readOpenRuntimeClaim:async()=>claims&&launch&&!complete?{...claim,trafficReserved:traffic>0}:null,
   completeRuntimeOpenClaim:async(input:any)=>{completeAttempts++;assert.deepEqual(input.challenge,challenge);assert.deepEqual(input.bootstrap,bootstrap);assert(!input.signal?.aborted);
     if(mode==='failing-commit')return null;if(complete)return null;complete++;return {phase:'done'};}
 };
 const observerConfig={
   origin:'https://runtime.example.invalid',authorizationToken:cfg.authorizationToken,signingKey:cfg.signingKey,
   observeProvider:async()=>({serviceId,deploymentId,commit:bootstrap.artifact,live:true,noCompetingDeployment:true,checkedAtMs:Date.now(),
       instances:[{id:mode==='changed-provider'&&finalReads>0?'srv-invented-xxxxx':instanceId,ready:true,createdAtMs:10}]}),
   fetchImpl:async(input:Parameters<typeof fetch>[0],init?:RequestInit)=>{
     const u=new URL(String(input));assert.equal(u.origin,'https://runtime.example.invalid');assert.equal(init?.redirect,'error');assert.equal((init?.headers as Record<string,string>).Authorization,'Bearer '+cfg.authorizationToken);
     const privateStage=u.pathname===recoveryPrivateReadyPath;if(privateStage)privateReads++;else{assert.equal(u.pathname,recoveryProofPath);finalReads++;}
     const n=u.searchParams.get('nonce')!;
     const pn=(mode==='change-private-nonce'&&privateStage&&privateReads===2||mode==='change-final-nonce'&&!privateStage)?'f'.repeat(64):processNonce;
     const proof=makeRuntimeProof({config:cfg,nonce:n,processNonce:pn,now:mode==='stale-proof'&&!privateStage?Date.now()-16000:Date.now(),
       observed:{...physical,ordinary:true,ssl:true,readOnly:true},databaseBinding:runtimeBindingForNonce(n,url)})!;
     if(!privateStage&&mode==='changed-authority')allowed=false;if(!privateStage&&mode==='abort-proof')ac.abort();
     if(!privateStage&&mode==='wrong-physical')return Response.json({...proof,role:'different_role'});
     if(!privateStage&&mode==='bad-hmac')return Response.json({...proof,signature:'e'.repeat(64)});
     return Response.json(proof);
   }
 };
 const coordinator=createRuntimeOpenCoordinator({bootstrap:{readBound:async()=>bound} as any,registry:registry as any,operatorPrivateKey,expectedRuntimeUrl:async()=>url,
   observeBeforeLaunch:async()=>observation(),openExactRuntimeRole:async(_b,_id,signal)=>{assert(!signal?.aborted);opened++;},observePrivateReady:async()=>observation(),
   observeTrafficAdmitted:async()=>{finalObservations++;return mode==='denied-final'?null:{...observation(),oldRuntimeClosed:!(mode==='changed-fence'&&finalObservations>1)};},
   expectedPhysicalIdentity:async()=>mode==='missing-physical'?null:physical,observePrivateProof:createRuntimePrivateReadyObserver(observerConfig),observeRuntimeProof:createRuntimeProofObserver(observerConfig)});
 const timing={serverMutationMs:120000,clientMutationMs:125000},handler=createRuntimeOpenHandler(coordinator,{timing});
 const client=createRuntimeOpenClient({operatorOrigin,timing,fetchImpl:async(input,init)=>handler(new Request(input,init))});
 return {ac,client,counts:()=>({claims,launch,opened,traffic,complete,completeAttempts,privateReads,finalReads,finalObservations})};
}
const live=()=>new AbortController().signal;
async function permits(f:ReturnType<typeof fixture>){assert(await f.client.ready(waiting,f.ac.signal));assert(await f.client.launch(waiting,f.ac.signal));return f.client.traffic(waiting,f.ac.signal);}
test('exact private proof twice then final proof and fences; one durable completion',async()=>{
 const f=fixture();const traffic=await permits(f);assert(traffic);assert(traffic.expiresAt-Date.now()<=15000);assert.equal(f.counts().privateReads,2);
 assert(await f.client.confirm(waiting,f.ac.signal));assert.equal(f.counts().complete,1);assert.equal(f.counts().finalReads,1);assert.equal(f.counts().finalObservations,2);
 assert.equal(await f.client.confirm(waiting,live()),false);assert.equal(await f.client.launch(waiting,live()),null);assert.equal(f.counts().opened,1);assert.equal(f.counts().completeAttempts,1);
});
test('wrong challenge and abort before claim have no effect',async()=>{const f=fixture();assert.equal(await f.client.launch({...waiting,challenge:{...challenge,databaseId:'wrong'}},live()),null);const ac=new AbortController();ac.abort();assert.equal(await f.client.launch(waiting,ac.signal),null);assert.equal(f.counts().claims,0);});
test('cancel launch reservation no role open or replay',async()=>{const f=fixture('abort-launch-reservation');assert.equal(await f.client.launch(waiting,f.ac.signal),null);assert.equal(f.counts().launch,1);assert.equal(f.counts().opened,0);assert.equal(await f.client.launch(waiting,live()),null);});
for(const mode of ['abort-traffic-reservation','change-private-nonce'] as const)test(mode+' preserves one reservation, denies traffic and confirm',async()=>{const f=fixture(mode);assert.equal(await permits(f),null);assert.equal(f.counts().traffic,1);assert.equal(await f.client.traffic(waiting,live()),null);assert.equal(await f.client.confirm(waiting,live()),false);});
test('missing physical config before traffic reservation denied',async()=>{const f=fixture('missing-physical');assert.equal(await permits(f),null);assert.equal(f.counts().traffic,0);});
for(const mode of ['change-final-nonce','changed-provider','changed-fence','changed-authority','abort-proof','bad-hmac','wrong-physical','stale-proof','denied-final'] as const)
 test('final confirmation refuses '+mode+'; no replay',async()=>{const f=fixture(mode);assert(await permits(f));assert.equal(await f.client.confirm(waiting,f.ac.signal),false);assert.equal(f.counts().completeAttempts,0);const reads=f.counts().finalReads;assert.equal(await f.client.confirm(waiting,live()),false);assert.equal(f.counts().finalReads,reads);});
test('unknown durable completion no retry',async()=>{const f=fixture('failing-commit');assert(await permits(f));assert.equal(await f.client.confirm(waiting,live()),false);assert.equal(await f.client.confirm(waiting,live()),false);assert.equal(f.counts().completeAttempts,1);});
test('bounded timing rejects invalid budget',()=>{assert.throws(()=>createRuntimeOpenClient({operatorOrigin,timing:{serverMutationMs:120000,clientMutationMs:120000}}));assert.throws(()=>createRuntimeOpenClient({operatorOrigin,timing:{serverMutationMs:120000,clientMutationMs:200000}}));});
test('role opening canceled during last role observation, no mutation or retry',async()=>{
 const ac=new AbortController();let reads=0,mutations=0;
 const row={actor:'invented_operator',roleName:'invented_role',canLogin:false,privileged:false,operatorCanInherit:true,operatorCanManage:true,operatorSuperuser:false,roleInheritsOtherRoles:false,otherMembers:false,ownsDatabase:false,sessions:0,prepared:0};
 const opening=createPostgresRuntimeOpening({control:{$queryRaw:async()=>{if(++reads===2)ac.abort();return [row]},$executeRawUnsafe:async()=>{mutations++;return 1}} as any,databaseId,runtimeRole:'invented_role',operatorRole:'invented_operator',attest:async()=>true,authorizeOpening:async()=>true,signal:ac.signal});
 await assert.rejects(opening.openOnce());await assert.rejects(opening.openOnce());assert.equal(mutations,0);
});
test('emergency aborted before GRANT LOGIN no mutation or retry',async()=>{const ac=new AbortController();let mutations=0;
 const opening=createEmergencyPostgresRuntimeOpening({control:{$queryRaw:async()=>[], $executeRawUnsafe:async()=>{mutations++;return 1}} as any,databaseId,runtimeRole:'invented_role',operatorRole:'invented_operator',databaseName:'mrnode_restore_0123456789abcdef',restoreRole:'mrnode_restore_role_0123456789abcdef',attest:async()=>true,authorizeOpening:async()=>true,signal:ac.signal});
 ac.abort();await assert.rejects(opening.openOnce());await assert.rejects(opening.openOnce());assert.equal(mutations,0);});
