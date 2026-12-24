import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer,request,type Server} from 'node:http';
import {EventEmitter,once} from 'node:events';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createRecoveryTrafficGate,recoveryTrafficPermitBytes,validRecoveryProofConfig} from '../../../src/lib/admin-database-backup/runtime-traffic-gate';
import type {RecoveryLaunchChallenge} from '../../../src/lib/admin-database-backup/runtime-launch-gate';
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const pub=publicKey.export({format:'pem',type:'spki'}).toString();
const host='example.invalid',proofPath='/api/internal/recovery/runtime-proof',privatePath='/__mrnode_recovery_private_ready',proofToken='t'.repeat(48),nonce='a'.repeat(64);
const challenge:RecoveryLaunchChallenge={installationId:'10000000-0000-4000-8000-000000000001',operationId:'10000000-0000-4000-8000-000000000002',revision:6,deploymentId:'dep-invented',databaseId:'demo',nonce:'b'.repeat(64),databaseBinding:'c'.repeat(64)};
const permit=(c=challenge,ttl=15000)=>{const expiresAt=Date.now()+ttl;return {expiresAt,signature:sign(null,recoveryTrafficPermitBytes(c,expiresAt),privateKey).toString('base64')};};
const listen=async(s:Server)=>{s.listen(0,'127.0.0.1');await once(s,'listening');return (s.address() as {port:number}).port;};
const close=async(s:Server)=>{s.closeAllConnections();await new Promise<void>(resolve=>s.close(()=>resolve()));};
async function call(port:number,path:string,method='GET',authorization?:string){
 return new Promise<{status:number}>((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port,path,method,headers:{host,...(authorization?{authorization}:{})}},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode!}));});req.on('error',reject);req.end();
 });
}
async function fixture(c=challenge,readiness:(signal:AbortSignal)=>Promise<boolean>=async()=>true){
 const seen:string[]=[];const childServer=createServer((req,res)=>{seen.push(req.method+' '+req.url);res.writeHead(200);res.end('local child');});
 const local=await listen(childServer),child=Object.assign(new EventEmitter(),{pid:1234,exitCode:null,signalCode:null,killed:false});
 const gate=createRecoveryTrafficGate({challenge:c,publicHost:host,publicProtocol:'https',localPort:local,operatorPublicKey:pub,verifyPrivateReadiness:readiness,preconfirmProof:{path:proofPath,authorizationToken:proofToken}});
 assert(gate.attachChild(child as any));assert(gate.markPrivateReady());const port=await listen(gate.server);
 return {gate,child,port,seen,async dispose(){gate.stop();await Promise.all([close(gate.server),close(childServer)]);}};
}
test('private and final proof paths distinct; ordinary GET and POST denied until exact durable confirmation',async()=>{
 const f=await fixture();try{
  assert.equal((await call(f.port,'/dashboard')).status,503);assert.equal(f.gate.confirmDurable(),false);
  assert.equal((await call(f.port,privatePath+'?nonce='+nonce,'GET','Bearer '+proofToken)).status,200);
  assert.equal((await call(f.port,proofPath+'?nonce='+nonce,'GET','Bearer '+proofToken)).status,503);
  assert(await f.gate.admit(permit()));assert.equal((await call(f.port,privatePath+'?nonce='+nonce,'GET','Bearer '+proofToken)).status,503);
  assert.equal((await call(f.port,'/dashboard')).status,503);assert.equal((await call(f.port,'/api/declarations','POST')).status,503);
  for(const [p,m,t] of [[proofPath+'?nonce='+nonce,'GET',''],[proofPath+'?nonce='+nonce,'GET','Bearer wrong'],[proofPath+'?nonce='+nonce+'&extra=1','GET','Bearer '+proofToken],[proofPath+'?nonce='+nonce,'POST','Bearer '+proofToken]])
   assert.equal((await call(f.port,p,m,t)).status,503);
  assert.equal((await call(f.port,proofPath+'?nonce='+nonce,'GET','Bearer '+proofToken)).status,200);
  assert(f.gate.confirmDurable());assert.equal(f.gate.confirmDurable(),false);assert.equal(await f.gate.admit(permit()),false);
  assert.equal((await call(f.port,'/dashboard')).status,200);assert.equal((await call(f.port,'/api/declarations','POST')).status,200);
  assert.equal((await call(f.port,proofPath+'?nonce='+nonce,'GET','Bearer '+proofToken)).status,404);
  f.child.emit('exit');assert.equal((await call(f.port,'/dashboard')).status,503);
 }finally{await f.dispose();}
});
test('denied confirmation closes and new process rejects replay',async()=>{
 const old=await fixture();try{assert(await old.gate.admit(permit()));old.gate.stop();assert.equal(old.gate.confirmDurable(),false);assert.equal(await old.gate.admit(permit()),false);}finally{await old.dispose();}
 const fresh=await fixture({...challenge,nonce:'d'.repeat(64)});try{assert.equal(await fresh.gate.admit(permit()),false);assert.equal((await call(fresh.port,'/dashboard')).status,503);}finally{await fresh.dispose();}
});
test('readiness timeout cannot be retried',async()=>{
 const f=await fixture(challenge,()=>new Promise(()=>{}));try{assert.equal(await f.gate.admit(permit(challenge,120)),false);assert.equal(await f.gate.admit(permit()),false);assert.equal(f.gate.confirmDurable(),false);}finally{await f.dispose();}
});
test('config forbids arbitrary routes and short auth',()=>{
 assert.equal(validRecoveryProofConfig(undefined),false);assert.equal(validRecoveryProofConfig({path:'/api/declarations',authorizationToken:proofToken}),false);
 assert.equal(validRecoveryProofConfig({path:proofPath,authorizationToken:'short'}),false);assert.equal(validRecoveryProofConfig({path:proofPath,authorizationToken:proofToken}),true);
});
