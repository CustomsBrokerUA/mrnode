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
import {recoveryLaunchPermitBytes,type RecoveryLaunchChallenge} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
import {recoveryTrafficPermitBytes} from '../../../src/lib/admin-database-backup/runtime-traffic-gate';
const key=generateKeyPairSync('ed25519'),pub=key.publicKey.export({type:'spki',format:'pem'}).toString();
const installationId='10000000-0000-4000-8000-000000000001',operationId='10000000-0000-4000-8000-000000000002';
const token='p'.repeat(48),nonce='c'.repeat(64),host='example.invalid';
const env={NODE_ENV:'test' as const,RENDER:'true',MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED:'1',MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS:'1',MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN:token,MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY:'a'.repeat(64),MRNODE_RECOVERY_BOOTSTRAP_TOKEN:'d'.repeat(64),RENDER_SERVICE_ID:'srv-invented',RENDER_INSTANCE_ID:'srv-invented-local',RENDER_GIT_COMMIT:'b'.repeat(40),MRNODE_DATABASE_BACKUP_ENTRY_ID:'synthetic-db',MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER:'123456789123456789',DATABASE_URL:'postgresql://synthetic_user:invented@db.example.invalid/synthetic?sslmode=require&sslaccept=strict'};
const listen=async(s:Server)=>{s.listen(0,'127.0.0.1');await once(s,'listening');return(s.address() as {port:number}).port;};
const close=async(s:Server)=>{s.closeAllConnections();await new Promise<void>(resolve=>s.close(()=>resolve()));};
const httpCall=(port:number,path:string,method='GET',auth?:string)=>new Promise<number>((resolve,reject)=>{const req=request({host:'127.0.0.1',port,path,method,headers:{host,...(auth?{authorization:auth}:{})}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});req.on('error',reject);req.end();});
const bootstrap=(q:BootstrapRequest,dbId='synthetic-db')=>{const result={installationId:q.installationId,operationId,deploymentId:'dep-invented',databaseId:dbId,instanceId:q.instanceId,nonce:q.nonce,databaseBinding:q.databaseBinding,launchRevision:3,expiresAt:Date.now()+10000};return {...result,signature:sign(null,runtimeBootstrapPermitBytes(result),key.privateKey).toString('base64')};};
const permit=(c:RecoveryLaunchChallenge,traffic=false)=>{const expiresAt=Date.now()+10000;return {expiresAt,signature:sign(null,(traffic?recoveryTrafficPermitBytes:recoveryLaunchPermitBytes)(c,expiresAt),key.privateKey).toString('base64')};};
async function scenario(confirmed:boolean,dbId='synthetic-db'){
 const directory=await mkdtemp(join(tmpdir(),'mrnode-primary-supervisor-'));const reserve=createServer(),localPort=await listen(reserve);await close(reserve);
 await mkdir(join(directory,'node_modules/next/dist/bin'),{recursive:true});await writeFile(join(directory,'package.json'),'{}');
 await writeFile(join(directory,'node_modules/next/dist/bin/next'),"const {createServer}=require('node:http');const p=Number(process.argv[process.argv.indexOf('--port')+1]);createServer((q,r)=>{r.writeHead(200);r.end('synthetic child');}).listen(p,'127.0.0.1');");
 let calls={ready:0,launch:0,traffic:0,confirm:0};let heldResolve!:()=>void,confirmResolve!:(ok:boolean)=>void;
 const held=new Promise<void>(resolve=>heldResolve=resolve),decision=new Promise<boolean>(resolve=>confirmResolve=resolve);
 const sup=createGuardedRuntimeSupervisor({runtimeEnv:env,installationId,appDirectory:directory,localPort,publicHost:host,publicProtocol:'https',operatorOrigin:'https://operator.example.invalid',operatorPublicKey:pub,pollIntervalMs:50,bootstrapClient:async q=>bootstrap(q,dbId),
 openClient:{ready:async()=>{calls.ready++;return true;},launch:async w=>{calls.launch++;return permit(w.challenge);},traffic:async w=>{calls.traffic++;return permit(w.challenge,true);},confirm:async()=>{calls.confirm++;heldResolve();return decision;}},
 verifyPrivateReadiness:async()=>{try{return(await fetch('http://127.0.0.1:'+localPort+'/health',{signal:AbortSignal.timeout(500)})).ok;}catch{return false;}}});
 const port=await listen(sup.server);
 try{
  const starting=sup.start();if(dbId!=='synthetic-db'){assert.equal(await starting,false);assert.equal(calls.launch,0);return;}
  await Promise.race([held,new Promise((_,reject)=>setTimeout(()=>reject(new Error('confirm not reached')),5000).unref())]);
  assert.equal(await httpCall(port,'/dashboard'),503);assert.equal(await httpCall(port,'/api/declarations','POST'),503);assert.equal(await httpCall(port,'/api/internal/recovery/runtime-proof?nonce='+nonce),503);assert.equal(await httpCall(port,'/api/internal/recovery/runtime-proof?nonce='+nonce,'GET','Bearer '+token),200);
  confirmResolve(confirmed);assert.equal(await starting,confirmed);assert.equal(await httpCall(port,'/dashboard'),confirmed?200:503);assert.equal(await sup.start(),false);assert.equal(calls.launch,1);assert.equal(calls.traffic,1);assert.equal(calls.confirm,1);
 }finally{confirmResolve(false);sup.stop();await close(sup.server);await rm(directory,{recursive:true,force:true});}
}
test('supervisor blocks until durable confirmation',()=>scenario(true));
test('denied confirmation closes child; no restart',()=>scenario(false));
test('wrong configured database never starts',()=>scenario(false,'other-db'));
