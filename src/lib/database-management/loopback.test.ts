// @vitest-environment node
import {afterEach,describe,it,expect,vi} from 'vitest';
import {createLoopbackServer} from '../../../scripts/database-manager/loopback.mjs';
import {createServer} from 'node:net';
async function availablePort(){const s=createServer();return await new Promise<number>((resolve,reject)=>{s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=(s.address() as {port:number}).port;s.close(()=>resolve(p));});});}
describe('loopback boundary',()=>{
 let server:ReturnType<typeof createLoopbackServer>|null=null;
 afterEach(async()=>{if(server)await server.close();server=null;});
 it('requires exact origin and pairing, accepts signed ticket only through coordinator',async()=>{
  const origin='https://test.invalid',port=await availablePort(),execute=vi.fn(async()=>({status:'completed'}));
  server=createLoopbackServer({origin,port,coordinator:{catalog:async()=>({revision:1,entries:[]}),execute}});
  await server.start();const base='http://127.0.0.1:'+port;
  expect((await fetch(base+'/catalog',{headers:{Origin:'https://other.invalid',Authorization:'Bearer '+server.pairing}})).status).toBe(403);
  expect((await fetch(base+'/catalog',{headers:{Origin:origin,Authorization:'Bearer incorrect'}})).status).toBe(403);
  const headers={Origin:origin,Authorization:'Bearer '+server.pairing};
  expect((await fetch(base+'/catalog',{headers})).status).toBe(200);
  const e={ticket:{intent:{kind:'switch'}},signature:'synthetic'};
  expect((await fetch(base+'/execute',{method:'POST',headers:{...headers,'X-MRNode-Ticket':Buffer.from(JSON.stringify(e)).toString('base64url')}})).status).toBe(200);
  expect(execute).toHaveBeenCalledWith(e,undefined);
 });
});
