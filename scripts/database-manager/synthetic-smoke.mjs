// Explicit isolated integration smoke. Never connects outside 127.0.0.1.
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {writeFile,mkdir,readFile} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {createPostgresOperator} from './postgres-operator.mjs';
import {createRegistry} from './registry.mjs';
import {createRecoveryArchiveStore} from './archive-store.mjs';
import {createCoordinator} from './coordinator.mjs';
import {withLocalRecovery} from './local-recovery.mjs';
import {issueTicket} from '../../src/lib/database-management/tickets.mjs';
const root=process.env.MRNODE_SYNTHETIC_ROOT,bin=process.env.MRNODE_SYNTHETIC_PG,ageDir=process.env.MRNODE_SYNTHETIC_AGE,shareDir=process.env.MRNODE_SYNTHETIC_SHARE;
if(process.env.MRNODE_SYNTHETIC_DATABASE_MANAGER!=='1'||![root,bin,ageDir,shareDir].every(x=>x&&isAbsolute(x))||!/mrnode-qa-/.test(root))throw Error('explicit synthetic-only setup required');
const port=Number(process.env.MRNODE_SYNTHETIC_PORT),owner={id:'fictional-owner',sessionVersion:0};
if(!Number.isInteger(port)||port<49152||port>65535)throw Error('unsafe synthetic port');
const config={localOnly:true,host:'127.0.0.1',port,adminUser:'synthetic_admin',controlDatabase:'postgres',psql:join(bin,'psql'),pgRestore:join(bin,'pg_restore'),age:join(ageDir,'age')};
const remote=createPostgresOperator(config),source=remote.identity('mrnode_qa_source');
if(!source||remote.manifest(source).tables.length!==33)throw Error('full synthetic schema required');
const role=remote.provisionRuntime(source);
let activeRuntime={...source,role:role.role},stopped=false;
const provider={
 async assertActive(e){if(stopped||activeRuntime.name!==e.name||activeRuntime.oid!==e.oid||activeRuntime.role!==e.role||!remote.exact(e).enabled)throw Error('pointer mismatch');},
 async stop(e){await this.assertActive(e);stopped=true;},
 async assertStopped(e){if(!stopped||activeRuntime.name!==e.name||activeRuntime.role!==e.role)throw Error('stop mismatch');},
 async resumeUnchanged(e){if(!stopped||activeRuntime.name!==e.name||!remote.exact(e).enabled)throw Error('resume mismatch');stopped=false;},
 async activate(e,rt){
   if(!stopped||remote.exact(activeRuntime).enabled||!remote.exact(e).enabled)throw Error('activation fence mismatch');
   const result=spawnSync(config.psql,['-X','-qAt','--no-password','-c','SELECT current_user||\':\'||count(*) FROM "Declaration"'],{env:{...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:e.name,PGUSER:rt.role,PGPASSWORD:rt.password,PGSSLMODE:'disable'},encoding:'utf8'});
   if(result.status!==0||result.stdout.trim()!==rt.role+':1')throw Error('runtime proof failed');
   activeRuntime={...e,role:rt.role};stopped=false;
 }
};
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const keyPath=join(root,'synthetic.agekey');
const agegen=spawnSync(join(ageDir,'age-keygen'),['-o',keyPath],{encoding:'utf8'});
const recipient=agegen.stderr.match(/Public key: (age1\w+)/)?.[1];
if(agegen.status!==0||!recipient)throw Error('synthetic age key failed');
const archiveDir=join(root,'retained');await mkdir(archiveDir,{mode:0o700});
const workDir=join(root,'local-recovery');await mkdir(workDir,{mode:0o700});
const registryPath=join(root,'registry.json');
await writeFile(registryPath,JSON.stringify({version:1,revision:0,activeDatabaseId:'initial',primaryDatabaseId:'initial',entries:[{id:'initial',label:'Initial synthetic',name:source.name,oid:source.oid,role:role.role,revision:0,state:'active',managed:true,retentionHold:false}],usedNonces:[],pending:null,recovery:null}),{mode:0o600,flag:'wx'});
const registry=createRegistry(registryPath),archiveStore=await createRecoveryArchiveStore(archiveDir,publicKey);
const coordinator=createCoordinator({registry,remote,archiveStore,provider,signer:publicKey,ownerId:owner.id,ownerEmail:'example@example.invalid',ageIdentityFile:keyPath,confirmLocal:async()=>true,withRecoveryLocal:fn=>withLocalRecovery({workRoot:workDir,shareDir,initdb:join(bin,'initdb'),pgCtl:join(bin,'pg_ctl'),psql:join(bin,'psql'),pgRestore:join(bin,'pg_restore'),age:join(ageDir,'age')},fn)});
async function makeArchive(e,n){
 const dump=spawnSync(join(bin,'pg_dump'),['--format=custom','--no-password'],{env:{...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:e.name,PGUSER:'synthetic_admin',PGSSLMODE:'disable'},maxBuffer:32*1024*1024});
 if(dump.status!==0)throw Error('synthetic dump failed');
 const crypt=spawnSync(config.age,['-r',recipient],{input:dump.stdout,maxBuffer:32*1024*1024});
 if(crypt.status!==0)throw Error('synthetic encryption failed');
 const ciphertext=crypt.stdout,hash=createHash('sha256').update(ciphertext).digest(),p=join(root,n+'.mrnode');
 const bytes=Buffer.concat([Buffer.from('MRNODE01'),sign(null,Buffer.concat([Buffer.from('MRNODE-DB-BACKUP/v1\0'),hash]),privateKey),ciphertext]);
 await writeFile(p,bytes,{mode:0o600,flag:'wx'});return {p,fileHash:hash.toString('hex'),fileBytes:bytes.length};
}
async function request(kind,targetId,archive){
 const state=await registry.read(),active=state.entries.find(e=>e.id===state.activeDatabaseId);
 const common={kind,activeDatabaseId:active.id,activeRevision:active.revision,catalogRevision:state.revision};
 const target=state.entries.find(e=>e.id===targetId);
 const intent=archive?{...common,fileHash:archive.fileHash,fileBytes:archive.fileBytes}:{...common,targetId,targetRevision:target?.revision??0,confirmation:targetId};
 const ticket=issueTicket({intent,owner,source:{name:active.name,oid:active.oid,role:active.role},key:privateKey});
 const result=await coordinator.execute(ticket,archive?createReadStream(archive.p):undefined);
 return {result,ticket};
}
const initial=(await registry.read()).entries[0],backup=await makeArchive(initial,'before');
const verified=await request('verify',null,backup);
if(!verified.result.catalog.recoveryVerifiedAt)throw Error('no independent proof');
console.log('VERIFY_FULL_SCHEMA_PASS',remote.manifest(initial).tables.length);
try{await coordinator.execute(verified.ticket,createReadStream(backup.p));throw Error('replay allowed');}catch(e){if(e.code!=='operation_pending_or_replayed')throw e;}
console.log('REPLAY_REFUSED');
const staleOwnerTicket=issueTicket({intent:{kind:'restore',activeDatabaseId:'initial',activeRevision:0,catalogRevision:(await registry.read()).revision,fileHash:backup.fileHash,fileBytes:backup.fileBytes},owner:{...owner,sessionVersion:9},source:{name:initial.name,oid:initial.oid,role:initial.role},key:privateKey});
const staleStream=createReadStream(backup.p);try{await coordinator.execute(staleOwnerTicket,staleStream);throw Error('revoked owner permitted');}catch(e){if(e.code!=='owner_mismatch')throw e;}finally{staleStream.destroy();}
console.log('STALE_OWNER_REFUSED');
const restored=await request('restore',null,backup);
const copy=restored.result.catalog.entries.find(e=>e.id!=='initial');
if(!copy||copy.state!=='restored')throw Error('no restored copy');
console.log('RESTORE_SEPARATE_PASS');
// A separate emergency clone must have zero reusable historical access and stay fenced.
const emergency=await remote.restore({archiveStream:createReadStream(backup.p),signer:publicKey,ageIdentityFile:keyPath,expectedHash:backup.fileHash,expectedBytes:backup.fileBytes,expectedManifest:remote.manifest(initial),prepared:async()=>{}});
remote.quarantineEmergency(emergency.target);
if(remote.exact(emergency.target).enabled)throw Error('emergency copy open');
remote.unfence(emergency.target);
const emergencyCheck=spawnSync(config.psql,['-X','-qAt','-c',`SELECT count(*) FROM "Declaration"; SELECT count(*) FROM "User" WHERE "passwordHash" IS NOT NULL OR role='ADMIN'; SELECT count(*) FROM "UserCompany" WHERE "isActive"; SELECT count(*) FROM "Company" WHERE "customsToken" IS NOT NULL OR "isActive"; SELECT count(*) FROM "GoogleIdentity"`],{env:{...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:emergency.target.name,PGUSER:'synthetic_admin',PGSSLMODE:'disable'},encoding:'utf8'});
if(emergencyCheck.status!==0||emergencyCheck.stdout.trim()!=='1\n0\n0\n0\n0')throw Error('emergency quarantine failed');
remote.fence(emergency.target);remote.drop(emergency.target,initial);
console.log('EMERGENCY_QUARANTINE_PASS');
// An actual independently held source connection survives a refused switch.
// Verify the exact source service resumes and the target remains fenced.
const held=spawn(config.psql,['-X','-qAt','--no-password','-v','ON_ERROR_STOP=1'],{env:{...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:initial.name,PGUSER:'synthetic_admin',PGSSLMODE:'disable'},stdio:['pipe','pipe','ignore']});
const heldClosed=once(held,'close');
try{
 const ready=new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('held connection not ready')),5000);
   let output='';
   held.stdout.on('data',chunk=>{output+=chunk.toString();if(output.includes('HELD_READY')){clearTimeout(timer);resolve();}});
   held.once('error',e=>{clearTimeout(timer);reject(e);});
   held.once('close',()=>{clearTimeout(timer);reject(Error('held connection closed early'));});
 });
 held.stdin.write("SELECT 'HELD_READY';\n");await ready;
 if(remote.sessions(initial)<1)throw Error('test session not held');
 const catalogBefore=await registry.read();
 try{await request('switch',copy.id);throw Error('held-session switch permitted');}catch(e){if(e.code!=='source_has_sessions')throw e;}
 const unchanged=await registry.read();
 await provider.assertActive(initial);
 if(unchanged.pending||unchanged.revision!==catalogBefore.revision||unchanged.activeDatabaseId!=='initial'||unchanged.primaryDatabaseId!=='initial'||remote.sessions(initial)<1||!remote.exact(initial).enabled||remote.exact(unchanged.entries.find(e=>e.id===copy.id)).enabled)throw Error('held-session refusal did not preserve original database');
 console.log('SOURCE_SESSION_REFUSED_RESUME_PASS');
}finally{held.stdin.end();await heldClosed;}
const switched=await request('switch',copy.id);
if(switched.result.catalog.activeDatabaseId!==copy.id||switched.result.catalog.primaryDatabaseId!=='initial'||remote.exact(initial).enabled)throw Error('source fence/switch failed');
console.log('SWITCH_RUNTIME_AND_FENCE_PASS');
const newActive=(await registry.read()).entries.find(e=>e.id===copy.id);
// A later write must prevent automatic rollback to the old database.
const later=spawnSync(config.psql,['-X','-qAt','-c',"UPDATE \"Declaration\" SET \"xmlData\"='fictional newer data' WHERE id='fictional-record'"],{env:{...process.env,PGHOST:'127.0.0.1',PGPORT:String(port),PGDATABASE:newActive.name,PGUSER:'synthetic_admin',PGSSLMODE:'disable'}});
if(later.status!==0)throw Error('synthetic later write failed');
const fresh=await makeArchive(newActive,'after');
await request('verify',null,fresh);
try{await request('switch','initial');throw Error('rollback lost new writes');}catch(e){if(e.code!=='rollback_has_new_writes')throw e;}
if(!remote.exact(newActive).enabled||remote.exact(initial).enabled)throw Error('rollback fence incorrect');
console.log('ROLLBACK_NEW_WRITE_REFUSED');
try{await request('delete','initial');throw Error('protected delete permitted');}catch(e){if(e.code!=='protected_database')throw e;}
console.log('PROTECTED_DELETE_REFUSED');
await request('promote','initial');
if((await registry.read()).primaryDatabaseId!==copy.id||(await registry.read()).entries.find(e=>e.id==='initial').retentionHold)throw Error('promotion failed');
console.log('PROMOTE_PASS');
await request('delete','initial');
if(remote.identity(initial.name)||!remote.exact(newActive).enabled)throw Error('wrong delete');
console.log('DELETE_INACTIVE_PASS');
