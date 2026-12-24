// @vitest-environment node
import { generateKeyPairSync,sign } from 'node:crypto';
import { once } from 'node:events';
import { PrismaClient } from '@prisma/client';
import { expect,it } from 'vitest';
import { createRecoveryNextLaunchGate,recoveryLaunchPermitBytes } from './runtime-launch-gate';
import { createRecoveryTrafficGate,recoveryTrafficPermitBytes } from './runtime-traffic-gate';
const enabled=process.env.MRNODE_FULL_RECOVERY_QA==='1';
it.runIf(enabled)('actual built MRNode login and archive through closed then released supervisor',async()=>{
 const url='postgresql://qa_real_runtime:fixture-local-only@127.0.0.1:38537/mrnode_synthetic?sslmode=disable';
 const provision=new PrismaClient({datasources:{db:{url:'postgresql://qaprovision:fixture-local-only@127.0.0.1:38537/mrnode_synthetic?sslmode=disable'}}});
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const pem=publicKey.export({type:'spki',format:'pem'}).toString();
 const pubPort=38538,localPort=38539,base='http://127.0.0.1:'+pubPort,local='http://127.0.0.1:'+localPort;
 const runtimeEnv:NodeJS.ProcessEnv={
   NODE_ENV:'production',PATH:process.env.PATH,HOME:process.env.HOME,DATABASE_URL:url,
   AUTH_SECRET:'fictional-local-only-not-real',AUTH_URL:base,AUTH_TRUST_HOST:'true',NEXT_TELEMETRY_DISABLED:'1',
   MRNODE_BACKGROUND_SYNC_ENABLED:'0',MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED:'1',MRNODE_OVERVIEW_ROLLOUT_ENABLED:'1',
 };
 const launcher=createRecoveryNextLaunchGate({scope:{installationId:'qa',operationId:'actual-application',revision:4,deploymentId:'local-fixture',databaseId:'synthetic'},runtimeEnv,operatorPublicKey:pem,appDirectory:process.cwd(),localPort});
 const traffic=createRecoveryTrafficGate({challenge:launcher.challenge,publicHost:'127.0.0.1:'+pubPort,publicProtocol:'http',localPort,operatorPublicKey:pem,preconfirmProof:{path:'/api/internal/recovery/runtime-proof',authorizationToken:'p'.repeat(48)},verifyPrivateReadiness:async()=>{
   const db=new PrismaClient({datasources:{db:{url}}});
   try{const check=await db.$queryRaw<Array<{db:string;actor:string}>>`SELECT current_database()::text db,current_user::text actor`;
     const res=await fetch(local+'/login',{redirect:'manual',signal:AbortSignal.timeout(3000)});
     return check[0]?.db==='mrnode_synthetic'&&check[0]?.actor==='qa_real_runtime'&&res.status===200;
   }finally{await db.$disconnect();}
 }});
 let child:null|ReturnType<NonNullable<typeof launcher['release']>>=null;
 const cookie=new Map<string,string>();
 const req=async(path:string,opts:RequestInit={})=>{
   const res=await fetch(base+path,{...opts,redirect:'manual',headers:{...opts.headers,cookie:[...cookie].map(([k,v])=>k+'='+v).join('; ')},signal:AbortSignal.timeout(15000)});
   for(const v of res.headers.getSetCookie()){const pair=v.split(';')[0];const i=pair.indexOf('=');if(i>0)cookie.set(pair.slice(0,i),pair.slice(i+1));}
   return res;
 };
 try{
   await provision.$executeRawUnsafe('ALTER ROLE qa_real_runtime NOLOGIN');
   traffic.server.listen(pubPort,'127.0.0.1');await once(traffic.server,'listening');
   expect((await req('/login')).status).toBe(503);
   expect((await req('/api/auth/session')).status).toBe(503);
   const locked=new PrismaClient({datasources:{db:{url}}});try{await expect(locked.$queryRaw`SELECT 1`).rejects.toThrow();}finally{await locked.$disconnect();}
   await provision.$executeRawUnsafe('ALTER ROLE qa_real_runtime LOGIN');
   const expiresAt=Date.now()+10000;
   child=launcher.release({expiresAt,signature:sign(null,recoveryLaunchPermitBytes(launcher.challenge,expiresAt),privateKey).toString('base64')});
   expect(child).not.toBeNull();expect(traffic.attachChild(child!)).toBe(true);
   let ready=false;for(let i=0;i<40;i++){try{const res=await fetch(local+'/login',{signal:AbortSignal.timeout(500)});if(res.status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,250));}
   expect(ready).toBe(true);expect(traffic.markPrivateReady()).toBe(true);
   expect((await req('/login')).status).toBe(503);
   const trafficExpiresAt=Date.now()+10000;
   expect(await traffic.admit({expiresAt:trafficExpiresAt,signature:sign(null,recoveryTrafficPermitBytes(launcher.challenge,trafficExpiresAt),privateKey).toString('base64')})).toBe(true);
   expect((await req('/login')).status).toBe(503);
   expect(traffic.confirmDurable()).toBe(true);
   expect((await req('/login')).status).toBe(200);
   expect((await req('/api/admin/backups/download',{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}})).status).toBe(404);
   for(const path of ['/api/admin/backups/restore/authorize','/api/admin/backups/restore/stage','/api/admin/backups/restore/prepare','/api/admin/backups/restore/verify','/api/admin/backups/switch','/api/admin/backups/manage'])expect((await req(path,{method:'POST',body:'{}',headers:{'Content-Type':'application/json'}})).status).toBe(404);
   const signInCsrf=await req('/api/auth/csrf');
   expect(signInCsrf.status).toBe(200);
   const {csrfToken}=await signInCsrf.json();
   const login=await req('/api/auth/callback/credentials',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({email:'test@gmail.com',password:'123456',csrfToken,callbackUrl:base+'/dashboard'})});
   console.log('synthetic login status',login.status,'redirect',login.headers.get('location')?.replace(base,''));
   expect([302,303]).toContain(login.status);
   const session=await req('/api/auth/session');
   const data=await session.json();
   expect(data.user?.email).toBe('test@gmail.com');
   const company=await provision.company.findUniqueOrThrow({where:{edrpou:'00000001'}});
   const archive=await req('/dashboard/archive?company='+company.id);
   expect(archive.status).toBe(200);
   const html=await archive.text();
   expect(html).toMatch(/Архів|архів/);
   expect(html).toContain('26UA000000000001U1');
   const other=await provision.company.findUniqueOrThrow({where:{edrpou:'00000002'}});
   expect(html).not.toContain('26UA000000000002U2');
   const badArchive=await req('/dashboard/archive?company='+other.id);
   const badHtml=await badArchive.text();
   expect(badHtml).not.toContain('26UA000000000001U1');
   expect(badHtml).not.toContain('26UA000000000002U2');
   console.log('actual MRNode authenticated archive returned the expected fictional declaration; wrong company rejected');
   expect(await provision.declaration.count()).toBe(2);
   const ended=once(child!,'exit');child!.kill('SIGTERM');await ended;
   expect((await req('/dashboard/archive')).status).toBe(503);
 }finally{
   traffic.stop();traffic.server.closeAllConnections();await new Promise<void>(r=>traffic.server.close(()=>r()));
   if(child&&child.exitCode===null&&child.signalCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await Promise.race([ended,new Promise(r=>setTimeout(r,3000))]);if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
   await provision.$executeRawUnsafe('ALTER ROLE qa_real_runtime NOLOGIN').catch(()=>{});
   await provision.$disconnect();
 }
},60000);
