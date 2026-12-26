// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {createRenderOperator} from '../../../scripts/database-manager/render-operator.mjs';
import {signConnectionProof} from './connection-proof.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const config={serviceId:'srv-synthetic',ownerId:'tea-synthetic',environmentId:'evm-synthetic',serviceName:'mrnode-test',repository:'https://github.com/example/synthetic',branch:'main',commit:'1'.repeat(40),token:'synthetic-token-not-real',probeToken:'a'.repeat(64),host:'test.aivencloud.com',port:12345,webOrigin:'https://test.invalid',webCaFile:'/etc/secrets/test.pem',archiveSigner:publicKey};
const initial={name:'source',oid:'123',role:'runtime'},target={name:'mrnode_restore_test',oid:'124',role:'newrole'};
const dbUrl=(e:typeof initial)=>'postgresql://'+e.role+':fictional@'+config.host+':'+config.port+'/'+e.name+'?sslmode=require&sslaccept=strict&sslcert=%2Fetc%2Fsecrets%2Ftest.pem&connection_limit=2&schema=public';
function fixture(extra:Record<string,unknown>={}){
 let suspended=false,url=dbUrl(initial),actual=initial;const writes:{method:string;path:string}[]=[];
 const fetchImpl=vi.fn(async(input:string|URL|Request,init?:RequestInit)=>{
  const u=new URL(String(input)),method=init?.method??'GET',p=u.pathname;
  if(method!=='GET')writes.push({method,path:p});
  if(u.origin===config.webOrigin){const headers=new Headers(init?.headers);return Response.json(signConnectionProof({...actual,commit:config.commit},headers.get('X-MRNode-Challenge')!,privateKey));}
  if(u.origin!=='https://api.render.com')throw Error('unapproved origin');
  if(p==='/v1/services/'+config.serviceId)return Response.json({id:config.serviceId,ownerId:config.ownerId,environmentId:config.environmentId,name:config.serviceName,type:'web_service',repo:config.repository,branch:config.branch,autoDeploy:'no',autoDeployTrigger:'off',serviceDetails:{plan:'free'},suspended:suspended?'suspended':'not_suspended',...extra});
  if(p.endsWith('/DATABASE_URL')){if(method==='PUT')url=JSON.parse(String(init?.body)).value;return Response.json({key:'DATABASE_URL',value:url});}
  if(p.endsWith('/MRNODE_MANAGER_PROBE_TOKEN'))return Response.json({key:'MRNODE_MANAGER_PROBE_TOKEN',value:config.probeToken});
  if(p.endsWith('/deploys'))return Response.json([{deploy:{id:'dep-test',status:'live',commit:{id:config.commit}}}]);
  if(p.endsWith('/suspend')){suspended=true;return new Response(null,{status:204});}
  if(p.endsWith('/resume')){suspended=false;if(url.includes(target.name))actual=target;return new Response(null,{status:204});}
  throw Error('unplanned request');
 });
 return {op:createRenderOperator(config,{fetchImpl:fetchImpl as typeof fetch,sleep:async()=>{}}),writes,fetchImpl};
}
describe('owner local Render management transport (fake provider only)',()=>{
 it('stops exact scoped service, changes only DATABASE_URL, resumes and checks live signed DB proof',async()=>{
  const f=fixture();await f.op.assertActive(initial);await f.op.stop(initial);await f.op.activate(target,{role:target.role,password:'fictional'});
  await f.op.assertActive(target);
  expect(f.writes.map(w=>w.method+':'+w.path.split('/').slice(-1)[0])).toEqual(['POST:suspend','PUT:DATABASE_URL','POST:resume']);
 });
 it.each([{serviceDetails:{plan:'starter'}},{ownerId:'tea-foreign'},{autoDeploy:'yes'},{repo:'https://github.com/example/other'}])('refuses incorrect provider scope %j before mutation',async(extra)=>{
  const f=fixture(extra);await expect(f.op.stop(initial)).rejects.toThrow();expect(f.writes).toEqual([]);
 });
 it('refuses activate without verified suspension',async()=>{const f=fixture();await expect(f.op.activate(target,{role:target.role,password:'fictional'})).rejects.toThrow();expect(f.writes).toEqual([]);});
});
