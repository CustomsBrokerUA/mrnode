import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PostgresControlRegistry} from '../../../src/lib/admin-database-backup/control-registry';
import {RECOVERY_COVERAGE_VERSION,ALL_RECOVERY_COVERAGE} from '../../../src/lib/admin-database-backup/recovery-coverage';
import {runtimeBindingForNonce} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
const installationId='10000000-0000-4000-8000-000000000001',operationId='10000000-0000-4000-8000-000000000002',claimId='10000000-0000-4000-8000-000000000003';
const url='postgresql://invented_role:invented@db.example.invalid/demo?sslmode=require&sslaccept=strict',nonce='a'.repeat(64);
const challenge={installationId,operationId,revision:6,deploymentId:'dep-invented',databaseId:'target',nonce,databaseBinding:runtimeBindingForNonce(nonce,url)};
const bootstrap={installationId,operationId,serviceId:'srv-invented',instanceId:'srv-invented-abcde',artifact:'a'.repeat(40),token:'b'.repeat(64),nonce:'c'.repeat(64),databaseBinding:runtimeBindingForNonce('c'.repeat(64),url)};
const snapshot={accounts:[{subject:'owner',enabled:true,sessionVersion:1,credentialEpoch:1,administrator:true}],grants:[]};
const catalog={revision:0,activeDatabaseId:'source',entries:[
 {id:'source',label:'Synthetic source',revision:0,state:'active',managed:true,retentionHold:false},
 {id:'target',label:'Synthetic target',revision:0,state:'restored',managed:true,retentionHold:false}]};
const original={revision:6,catalog,operation_id:operationId,operation:{phase:'open-target',originalId:'source',targetId:'target',activeId:'target',revision:6,expectedWorkerCount:0}};
type Mode='ok'|'missing-traffic'|'wrong-bootstrap'|'changed-authority'|'stale-artifact'|'abort-lock'|'abort-write'|'abort-completion'|'abort-after-commit'|'expired-after-lock'|'expired-bootstrap';
function fixture(mode:Mode='ok'){
 const ac=new AbortController();let data=structuredClone(original),done=false,writes=0,rollbacks=0,txCalls=0;
 const trace:string[]=[];const clock=Date.now(),realNow=Date.now;
 const control={$queryRaw:async()=>[structuredClone(data)],$transaction:async(fn:(tx:any)=>Promise<unknown>)=>{
    txCalls++;const local=structuredClone(data);let localDone=done,localWrites=0;
    const tx={$queryRaw:async(parts:TemplateStringsArray,...values:unknown[])=>{
       const q=parts.join('?');
       if(q.includes('FROM mrnode_control.registry')&&q.includes('FOR UPDATE')){trace.push('registry-lock');if(mode==='abort-lock')ac.abort();if(mode==='expired-after-lock')Date.now=()=>clock+16000;return [local];}
       if(q.includes('JOIN mrnode_control.runtime_launch_claim l')&&q.includes('JOIN mrnode_control.runtime_traffic_claim t')){
        trace.push('exact-join');assert(q.includes('s.completed_at IS NULL'));assert(q.includes('b.bound_at IS NOT NULL'));assert(q.includes('b.expires_at>clock_timestamp()'));
        assert(q.includes('b.token_digest'));assert(q.includes('a.revision=s.revision-2'));assert(q.includes('v.revision=s.revision-1'));
        for(const x of [challenge.nonce,challenge.deploymentId,challenge.databaseId,bootstrap.instanceId,bootstrap.nonce,bootstrap.serviceId,bootstrap.artifact,claimId])assert(values.includes(x));
        assert(!values.includes(bootstrap.token));return [{ok:!['missing-traffic','wrong-bootstrap'].includes(mode)&&!localDone}];}
       if(q.includes('SELECT EXISTS(SELECT 1 FROM mrnode_control.runtime_bootstrap b')){trace.push('bootstrap-fresh');return [{ok:mode!=='expired-bootstrap'}];}
       if(q.includes('pg_advisory_xact_lock')){trace.push('authority-lock');return [{locked:1}];}
       if(q.includes('FROM mrnode_control.recovery_authority')){trace.push('authority-read');return [{access_epoch:mode==='changed-authority'?2:1,complete:true,coverage_version:RECOVERY_COVERAGE_VERSION,coverage_mask:ALL_RECOVERY_COVERAGE,snapshot}];}
       if(q.includes('FROM mrnode_control.switch_preflight')){trace.push('preflight');return [{access_epoch:1,target_snapshot:snapshot}];}
       if(q.includes('FROM mrnode_control.switch_access_artifact')){trace.push('artifact');return [{complete:mode!=='stale-artifact'}];}
       if(q.includes('FROM mrnode_control.switch_step_claim')&&/SELECT claim_id, *phase/.test(q)){trace.push('generic-claim');return [{claim_id:claimId,phase:'open-target',completed:localDone}];}
       throw new Error('unexpected mock query');
      },
      $executeRaw:async(parts:TemplateStringsArray,...values:any[])=>{
       const q=parts.join('?');localWrites++;
       if(q.includes('UPDATE mrnode_control.registry')){trace.push('catalog-write');local.revision=values[0];local.catalog=JSON.parse(values[1]);local.operation_id=values[2];local.operation=values[3]===null?null:JSON.parse(values[3]);if(mode==='abort-write')ac.abort();return 1;}
       if(q.includes('INSERT INTO mrnode_control.switch_audit')){trace.push('audit-write');return 1;}
       if(q.includes('UPDATE mrnode_control.switch_step_claim')){trace.push('claim-complete');localDone=true;if(mode==='abort-completion')ac.abort();return 1;}
       throw new Error('unexpected mock mutation');
      }};
    try{const result=await fn(tx);data=local;done=localDone;writes+=localWrites;if(mode==='abort-after-commit')ac.abort();return result;}catch(e){rollbacks++;throw e;}
 }};
 const registry=new PostgresControlRegistry(control as any,installationId);
 return {registry,ac,trace,input:()=>({claimId,challenge,bootstrap,proofIssuedAtMs:clock,signal:ac.signal}),state:()=>({data,done,writes,rollbacks,txCalls}),restore:()=>{Date.now=realNow;}};
}
test('actual registry checks exact claims and authority in one mock transaction',async()=>{
 const f=fixture();try{const r=await f.registry.completeRuntimeOpenClaim(f.input());assert.equal(r?.phase,'done');assert.equal(f.state().data.catalog.activeDatabaseId,'target');assert.equal(f.state().done,true);assert.equal(f.state().writes,3);
 assert.deepEqual(f.trace,['registry-lock','exact-join','authority-lock','authority-read','preflight','artifact','bootstrap-fresh','catalog-write','audit-write','claim-complete']);
 assert.equal(await f.registry.completeRuntimeOpenClaim(f.input()),null);assert.equal(f.state().writes,3);}finally{f.restore();}
});
for(const mode of ['missing-traffic','wrong-bootstrap','changed-authority','stale-artifact','abort-lock','expired-after-lock','expired-bootstrap'] as const)
 test('atomic registry denies '+mode+' before mutation',async()=>{const f=fixture(mode);try{assert.equal(await f.registry.completeRuntimeOpenClaim(f.input()),null);assert.equal(f.state().writes,0);assert.equal(f.state().done,false);assert.equal(f.state().data.catalog.activeDatabaseId,'source');}finally{f.restore();}});
for(const mode of ['abort-write','abort-completion'] as const)
 test('abort after transaction '+mode+' rolls back',async()=>{const f=fixture(mode);try{assert.equal(await f.registry.completeRuntimeOpenClaim(f.input()),null);assert.equal(f.state().writes,0);assert.equal(f.state().rollbacks,1);assert.equal(f.state().done,false);}finally{f.restore();}});
test('ambiguous postcommit cancel denies and never replays',async()=>{const f=fixture('abort-after-commit');try{assert.equal(await f.registry.completeRuntimeOpenClaim(f.input()),null);assert.equal(f.state().done,true);assert.equal(await f.registry.completeRuntimeOpenClaim({...f.input(),signal:new AbortController().signal}),null);assert.equal(f.state().writes,3);}finally{f.restore();}});
test('older generic paths cannot complete guarded open',async()=>{const f=fixture();try{assert.equal(await f.registry.completeClaimedSwitchStep(operationId,claimId,{revision:6,type:'writes-enabled',observedDatabaseId:'target',workerCount:0},challenge.deploymentId),null);assert.equal(await f.registry.recordObservation(operationId,{revision:6,type:'writes-enabled',observedDatabaseId:'target',workerCount:0}),null);assert.equal(f.state().writes,0);}finally{f.restore();}});
test('hosted admission rejects legacy one-worker fixture mode',async()=>{const f=fixture();try{assert.deepEqual(await f.registry.startSwitchWithAuthority({intent:{fromId:'source',toId:'target',toRevision:0,catalogRevision:0,confirmation:'target'},authorizedOwner:true,reauthenticated:true,deploymentSupported:true,expectedWorkerCount:1}),{decision:'unavailable'});assert.equal(f.state().txCalls,0);}finally{f.restore();}});
