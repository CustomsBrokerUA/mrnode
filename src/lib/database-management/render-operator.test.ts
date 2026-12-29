// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {createRenderOperator} from '../../../scripts/database-manager/render-operator.mjs';
import {signConnectionProof} from './connection-proof.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const config={serviceId:'srv-synthetic',ownerId:'tea-synthetic',environmentId:'evm-synthetic',serviceName:'mrnode-test',repository:'https://github.com/example/synthetic',branch:'main',commit:'1'.repeat(40),token:'synthetic-token-not-real',probeToken:'a'.repeat(64),host:'test.aivencloud.com',port:12345,webOrigin:'https://test.invalid',webCaFile:'/etc/secrets/test.pem',archiveSigner:publicKey};
const initial={name:'source',oid:'123',role:'runtime'},target={name:'mrnode_restore_test',oid:'124',role:'newrole'};
const dbUrl=(e:typeof initial)=>'postgresql://'+e.role+':fictional@'+config.host+':'+config.port+'/'+e.name+'?sslmode=require&sslaccept=strict&sslcert=%2Fetc%2Fsecrets%2Ftest.pem&connection_limit=2&schema=public';
function fixture(extra:Record<string,unknown>={},mode:'normal'|'stale'|'foreign'|'lost'|'failed'|'drift'|'competing'|'wrong-proof'|'no-id'|'pending'='normal'){
 let suspended=false,url=dbUrl(initial),actual=initial,deployId='dep-test',deployCommit=config.commit,deployStatus='live',polls=0;const writes:{method:string;path:string;body?:unknown}[]=[];
 const fetchImpl=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
  const u=new URL(String(input)),method=init?.method??'GET',p=u.pathname;
  if(method!=='GET')writes.push({method,path:p,body:init?.body?JSON.parse(String(init.body)):undefined});
  if(u.origin===config.webOrigin){const headers=new Headers(init?.headers);return Response.json(signConnectionProof({...actual,commit:config.commit},headers.get('X-MRNode-Challenge')!,privateKey));}
  if(u.origin!=='https://api.render.com')throw Error('unapproved origin');
  if(p==='/v1/services/'+config.serviceId)return Response.json({id:config.serviceId,ownerId:config.ownerId,environmentId:config.environmentId,name:config.serviceName,type:'web_service',repo:config.repository,branch:config.branch,autoDeploy:'no',autoDeployTrigger:'off',serviceDetails:{plan:'free'},suspended:suspended?'suspended':'not_suspended',...extra});
  if(p.endsWith('/DATABASE_URL')){if(method==='PUT')url=JSON.parse(String(init?.body)).value;return Response.json({key:'DATABASE_URL',value:url});}
  if(p.endsWith('/MRNODE_MANAGER_PROBE_TOKEN'))return Response.json({key:'MRNODE_MANAGER_PROBE_TOKEN',value:config.probeToken});
  if(p.endsWith('/deploys')){
   if(method==='POST'){
    expect(JSON.parse(String(init?.body))).toEqual({commitId:config.commit});
    expect(suspended).toBe(false);
    if(mode==='lost')return new Response(null,{status:503});
    if(mode==='no-id')return Response.json({status:'created'});
    if(mode!=='stale'){deployId='dep-new';deployCommit=mode==='foreign'?'2'.repeat(40):config.commit;deployStatus=mode==='failed'?'build_failed':mode==='pending'?'build_in_progress':'live';}
    // Even a correct proof cannot replace proof of a newly deployed exact commit.
    if(url.includes(target.name)&&mode!=='wrong-proof')actual=target;
    return Response.json({id:'dep-new',commit:{id:config.commit},status:'created'});
   }
   if(mode==='pending'&&deployId==='dep-new'&&++polls>=2)deployStatus='live';
   if(mode==='competing'&&deployId==='dep-new')return Response.json([{deploy:{id:'dep-other',status:'build_in_progress',commit:{id:config.commit}}},{deploy:{id:deployId,status:deployStatus,commit:{id:deployCommit}}}]);
   return Response.json([{deploy:{id:deployId,status:deployStatus,commit:{id:deployCommit}}}]);
  }
  if(p.endsWith('/suspend')){suspended=true;return new Response(null,{status:204});}
  if(p.endsWith('/resume')){suspended=false;if(mode==='drift')url=dbUrl(initial);return new Response(null,{status:204});}
  throw Error('unplanned request');
 });
 return {op:createRenderOperator(config,{fetchImpl:fetchImpl as typeof fetch,sleep:async()=>{}}),writes,fetchImpl};
}
describe('owner local Render management transport (fake provider only)',()=>{
 it('stops exact scoped service, changes only DATABASE_URL, resumes, pins a new deployment and checks signed DB proof',async()=>{
  const f=fixture();await f.op.assertActive(initial);await f.op.stop(initial);await f.op.activate(target,{role:target.role,password:'fictional'});
  await f.op.assertActive(target);
  expect(f.writes.map(w=>w.method+':'+w.path.split('/').slice(-1)[0])).toEqual(['POST:suspend','PUT:DATABASE_URL','POST:resume','POST:deploys']);
 });
 it.each(['stale','foreign','lost','failed','competing','wrong-proof','no-id'] as const)('fails closed without a second deploy on %s',async(mode)=>{
  const f=fixture({},mode);await f.op.stop(initial);
  await expect(f.op.activate(target,{role:target.role,password:'fictional'})).rejects.toThrow();
  expect(f.writes.filter(w=>w.path.endsWith('/deploys'))).toHaveLength(1);
 });
 it('waits for the requested deploy to become live',async()=>{
  const f=fixture({},'pending');await f.op.stop(initial);await f.op.activate(target,{role:target.role,password:'fictional'});
  expect(f.writes.filter(w=>w.path.endsWith('/deploys'))).toHaveLength(1);
 });
 it('refuses a deploy if binding drifts on resume',async()=>{
  const f=fixture({},'drift');await f.op.stop(initial);
  await expect(f.op.activate(target,{role:target.role,password:'fictional'})).rejects.toThrow();
  expect(f.writes.filter(w=>w.path.endsWith('/deploys'))).toHaveLength(0);
 });
 it('resumes unchanged without triggering a new deployment',async()=>{
  const f=fixture();await f.op.stop(initial);await f.op.resumeUnchanged(initial);
  expect(f.writes.map(w=>w.method+':'+w.path.split('/').slice(-1)[0])).toEqual(['POST:suspend','POST:resume']);
 });
 it.each([{serviceDetails:{plan:'starter'}},{ownerId:'tea-foreign'},{autoDeploy:'yes'},{repo:'https://github.com/example/other'}])('refuses incorrect provider scope %j before mutation',async(extra)=>{
  const f=fixture(extra);await expect(f.op.stop(initial)).rejects.toThrow();expect(f.writes).toEqual([]);
 });
 it('refuses activate without verified suspension',async()=>{const f=fixture();await expect(f.op.activate(target,{role:target.role,password:'fictional'})).rejects.toThrow();expect(f.writes).toEqual([]);});
});
