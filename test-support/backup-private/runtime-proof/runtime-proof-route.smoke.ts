import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GET} from '../../../src/app/api/internal/recovery/runtime-proof/route';
import {fixture,queries} from './fake-runtime-db';
import {noteRecoveryWorkerState,observedRecoveryWorkerState} from '../../../src/lib/admin-database-backup/runtime-proof-worker-state';
import {parseRecoveryProofConfig,recoveryProofPath,verifyRuntimePhysicalProof} from '../../../src/lib/admin-database-backup/runtime-proof-shared';
import {runtimeBindingForNonce} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
const env={NODE_ENV:'test' as const,MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED:'1',MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS:'1',
 MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN:'p'.repeat(48),MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY:'a'.repeat(64),
 RENDER_SERVICE_ID:'srv-invented',RENDER_INSTANCE_ID:'srv-invented-local',RENDER_GIT_COMMIT:'b'.repeat(40),
 MRNODE_DATABASE_BACKUP_ENTRY_ID:'synthetic-db',MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER:'123456789123456789',
 DATABASE_URL:'postgresql://synthetic_user:invented@db.example.invalid/synthetic?sslmode=require&sslaccept=strict'};
const c=parseRecoveryProofConfig(env)!,actual={database:c.database,cluster:c.cluster,role:c.role,ordinary:true,ssl:true,readOnly:true};
const nonce='c'.repeat(64),url='https://example.invalid'+recoveryProofPath+'?nonce='+nonce;
const req=(auth=true,signal?:AbortSignal)=>new Request(url,{headers:auth?{Authorization:'Bearer '+c.authorizationToken}:{},signal});
test('actual GET denies missing worker marker, auth, disabled config before any DB query',async()=>{
 Object.assign(process.env,env);fixture(actual);assert.equal((await GET(req())).status,404);assert.equal(queries.length,0);
 noteRecoveryWorkerState(true);assert.equal((await GET(req(false))).status,404);assert.equal(queries.length,0);
 process.env.MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED='0';assert.equal((await GET(req())).status,404);assert.equal(queries.length,0);
 process.env.MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED='1';
});
test('actual GET signs only bounded readonly physical observation',async()=>{
 fixture(actual);const response=await GET(req());assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(queries.slice(0,2),['SET TRANSACTION READ ONLY',"SET LOCAL statement_timeout='4s'"]);assert.match(queries[2],/pg_control_system/);assert.doesNotMatch(queries[2],/"User"|"Company"|"Declaration"/);
 const p=await response.json(),marker=observedRecoveryWorkerState()!;
 assert(verifyRuntimePhysicalProof(p,{nonce,processNonce:marker.processNonce,serviceId:c.serviceId,instanceId:c.instanceId,commit:c.commit,databaseId:c.databaseId,database:c.database,cluster:c.cluster,role:c.role,databaseBinding:runtimeBindingForNonce(nonce,c.databaseUrl)},c.signingKey,Date.now()));
});
test('actual GET denies mismatched identity, SQL failure and cancellation',async()=>{
 for(const bad of [{...actual,role:'other_role'},{...actual,ssl:false},{...actual,readOnly:false}]){
  fixture(bad);const r=await GET(req());assert.equal(r.status,404);assert.equal(await r.text(),'');
 }
 fixture(actual,true);assert.equal((await GET(req())).status,404);
 const controller=new AbortController();fixture(actual,false,()=>controller.abort());assert.equal((await GET(req(true,controller.signal))).status,404);
});
