import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRuntimePrivateReadyObserver,createRuntimeProofObserver} from '../../../src/lib/admin-database-backup/runtime-proof-observer';
import {makeRuntimeProof,recoveryProofPath,recoveryPrivateReadyPath,type ProofConfig} from '../../../src/lib/admin-database-backup/runtime-proof-shared';
import {runtimeBindingForNonce} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
const c:ProofConfig={authorizationToken:'p'.repeat(48),signingKey:'a'.repeat(64),databaseUrl:'postgresql://invented_role:invented@db.example.invalid/synthetic?sslmode=require&sslaccept=strict',database:'synthetic',cluster:'123456789',role:'invented_role',serviceId:'srv-invented',instanceId:'srv-invented-hibernate-a123456-abc12',commit:'b'.repeat(40),databaseId:'synthetic'};
const now=30000,processNonce='c'.repeat(64),expected={processNonce,serviceId:c.serviceId,instanceId:c.instanceId,commit:c.commit,databaseId:c.databaseId,database:c.database,cluster:c.cluster,role:c.role,deploymentId:'dep-invented',runtimeDatabaseUrl:c.databaseUrl},actual={database:c.database,cluster:c.cluster,role:c.role,ordinary:true,ssl:true,readOnly:true};
const provider={serviceId:c.serviceId,deploymentId:expected.deploymentId,commit:c.commit,live:true,noCompetingDeployment:true,checkedAtMs:now,instances:[{id:'srv-invented-abc12',ready:true,createdAtMs:now-1000}],instanceIdentityMode:'render-free-hibernate' as const};
type Mode='ok'|'wrong-nonce'|'bad-sig'|'changed-instance'|'changed-commit'|'multiple'|'unapproved-alias'|'redirect'|'oversize'|'aborted'|'wrong-role'|'stale';
async function scenario(mode:Mode,privateStage=false){let providerCalls=0,fetchCalls=0;const controller=new AbortController();
 const config={origin:'https://example.invalid',authorizationToken:c.authorizationToken,signingKey:c.signingKey,now:()=>now,
   observeProvider:async()=>{providerCalls++;if(mode==='multiple')return {...provider,instances:[...provider.instances,...provider.instances]};if(mode==='unapproved-alias')return {...provider,instanceIdentityMode:undefined};
    if(providerCalls===2&&mode==='changed-instance')return {...provider,instances:[{...provider.instances[0],createdAtMs:now-500}]};if(providerCalls===2&&mode==='changed-commit')return {...provider,commit:'e'.repeat(40)};return provider;},
   fetchImpl:async(url:Parameters<typeof fetch>[0],init?:RequestInit)=>{fetchCalls++;const u=new URL(String(url));assert.equal(u.origin,'https://example.invalid');assert.equal(u.pathname,privateStage?recoveryPrivateReadyPath:recoveryProofPath);assert.equal(init?.redirect,'error');
    const nonce=u.searchParams.get('nonce')!;if(mode==='redirect')return Response.redirect('https://other.invalid',302);if(mode==='oversize')return Response.json({extra:'x'.repeat(5000)});if(mode==='aborted')controller.abort();
    const proof=makeRuntimeProof({config:c,observed:actual,nonce:mode==='wrong-nonce'?'f'.repeat(64):nonce,processNonce,now:mode==='stale'?now-16000:now,databaseBinding:runtimeBindingForNonce(nonce,c.databaseUrl)})!;
    return Response.json(mode==='bad-sig'?{...proof,signature:'f'.repeat(64)}:mode==='wrong-role'?{...proof,role:'other_role'}:proof);}};
 const result=await (privateStage?createRuntimePrivateReadyObserver(config)(expected,controller.signal):createRuntimeProofObserver(config)(expected,controller.signal));
 if(mode==='ok'){assert(result);assert.equal(result.processNonce,processNonce);assert.equal(providerCalls,2);assert.equal(fetchCalls,1);}else{assert.equal(result,null);if(mode==='multiple'||mode==='unapproved-alias')assert.equal(fetchCalls,0);}
}
test('operator obtains authenticated private and final proof around exact provider checks',async()=>{await scenario('ok',true);await scenario('ok');});
for(const mode of ['changed-instance','changed-commit','multiple','unapproved-alias','wrong-nonce','bad-sig','wrong-role','stale','redirect','oversize','aborted'] as const)test('observer denies '+mode,()=>scenario(mode));
