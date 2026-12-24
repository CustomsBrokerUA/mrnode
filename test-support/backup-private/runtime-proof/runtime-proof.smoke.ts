import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseRecoveryProofConfig,makeRuntimeProof,verifyRuntimePhysicalProof,authorizedRecoveryProofRequest,recoveryProofPath} from '../../../src/lib/admin-database-backup/runtime-proof-shared';
import {noteRecoveryWorkerState,observedRecoveryWorkerState} from '../../../src/lib/admin-database-backup/runtime-proof-worker-state';
import {runtimeBindingForNonce} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
const env={NODE_ENV:'test' as const,MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED:'1',MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS:'1',
 MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN:'p'.repeat(48),MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY:'a'.repeat(64),
 RENDER_SERVICE_ID:'srv-invented',RENDER_INSTANCE_ID:'srv-invented-local',RENDER_GIT_COMMIT:'b'.repeat(40),
 MRNODE_DATABASE_BACKUP_ENTRY_ID:'synthetic-db',MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER:'123456789123456789',
 DATABASE_URL:'postgresql://synthetic_user:invented@db.example.invalid/synthetic?sslmode=require&sslaccept=strict'};
const config=parseRecoveryProofConfig(env)!;
const nonce='c'.repeat(64),processNonce='d'.repeat(64),now=30000;
const args={config,nonce,processNonce,now,databaseBinding:runtimeBindingForNonce(nonce,env.DATABASE_URL),
 observed:{database:'synthetic',cluster:env.MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER,role:'synthetic_user',ordinary:true,ssl:true,readOnly:true}};
const expected={nonce,processNonce,serviceId:config.serviceId,instanceId:config.instanceId,commit:config.commit,
 databaseId:config.databaseId,database:config.database,cluster:config.cluster,role:config.role,databaseBinding:args.databaseBinding};
const auth={Authorization:'Bearer '+config.authorizationToken},url='https://example.invalid'+recoveryProofPath+'?nonce='+nonce;
test('configuration default-off, exact strict settings required',()=>{
 assert(config);assert.equal(parseRecoveryProofConfig({}),null);
 for(const delta of [{MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED:'0'},{MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS:'0'},
  {MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN:'short'},{MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY:'not-hex'},
  {RENDER_INSTANCE_ID:'srv-other-instance'},{RENDER_GIT_COMMIT:'unknown'},{MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER:'foreign'},
  {DATABASE_URL:env.DATABASE_URL.replace('strict','accept_invalid_certs')},{DATABASE_URL:env.DATABASE_URL+'&sslmode=disable'},
  {DATABASE_URL:env.DATABASE_URL+'&unexpected=1'}])assert.equal(parseRecoveryProofConfig({...env,...delta}),null);
});
test('exact method, route, nonce, bearer, uncanceled request',()=>{
 assert.equal(authorizedRecoveryProofRequest(new Request(url,{headers:auth}),config),nonce);
 for(const req of [new Request(url),new Request(url,{headers:{Authorization:'Bearer wrong'}}),new Request(url+'&extra=1',{headers:auth}),
  new Request(url+'&nonce='+nonce,{headers:auth}),new Request(url,{method:'POST',headers:auth,body:'hello'}),
  new Request(url.replace(recoveryProofPath,'/api/declarations'),{headers:auth}),new Request(url.replace('?nonce=','?%6Eonce='),{headers:auth})])
  assert.equal(authorizedRecoveryProofRequest(req,config),null);
 const controller=new AbortController();controller.abort();assert.equal(authorizedRecoveryProofRequest(new Request(url,{headers:auth,signal:controller.signal}),config),null);
});
test('physical wrong identity, TLS or writable observation denied',()=>{
 assert(makeRuntimeProof(args));
 for(const delta of [{database:'other'},{cluster:'987654321'},{role:'other_role'},{ordinary:false},{ssl:false},{readOnly:false}])
  assert.equal(makeRuntimeProof({...args,observed:{...args.observed,...delta}}),null);
});
test('signed proof matches independent exact identity and freshness',()=>{
 const proof=makeRuntimeProof(args)!;assert(verifyRuntimePhysicalProof(proof,expected,config.signingKey,now+100));
 for(const key of Object.keys(expected) as (keyof typeof expected)[]){
  assert.equal(verifyRuntimePhysicalProof(proof,{...expected,[key]:'different'},config.signingKey,now+100),false);
  assert.equal(verifyRuntimePhysicalProof({...proof,[key]:'different'},expected,config.signingKey,now+100),false);
 }
 for(const p of [{...proof,workerCount:1},{...proof,signature:'f'.repeat(64)},{...proof,issuedAtMs:now+100},{...proof,extra:1}])
  assert.equal(verifyRuntimePhysicalProof(p,expected,config.signingKey,now),false);
 assert.equal(verifyRuntimePhysicalProof(proof,expected,'f'.repeat(64),now),false);
 assert.equal(verifyRuntimePhysicalProof(proof,expected,config.signingKey,now+15001),false);
 assert.equal(verifyRuntimePhysicalProof(proof,expected,config.signingKey,now-1),false);
 const serialized=JSON.stringify(proof);assert(!serialized.includes(config.databaseUrl));assert(!serialized.includes(config.signingKey));assert(!serialized.includes(config.authorizationToken));
});
test('instrumentation cannot attest suppression after possible worker start',()=>{
 assert.equal(observedRecoveryWorkerState(),null);
 noteRecoveryWorkerState(true);const observed=observedRecoveryWorkerState()!;assert(observed.workersSuppressed);assert.match(observed.processNonce,/^[a-f0-9]{64}$/);
 noteRecoveryWorkerState(false);assert.equal(observedRecoveryWorkerState(),null);
 noteRecoveryWorkerState(true);assert.equal(observedRecoveryWorkerState(),null);
});
