// @vitest-environment node
import { generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createRecoveryNextLaunchGate, matchesExpectedRuntimeUrl, recoveryLaunchPermitBytes } from './runtime-launch-gate';
import {createGuardedRuntimeSupervisor} from './guarded-runtime-supervisor';
import {runtimeBootstrapPermitBytes} from './runtime-bootstrap';
import { createRecoveryTrafficGate,recoveryTrafficPermitBytes } from './runtime-traffic-gate';

const enabled = process.env.MRNODE_SYNTHETIC_NEXT_LAUNCH === '1';
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function unusedLoopbackPort(): Promise<number> {
    const server = createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    return address.port;
}

describe.skipIf(!enabled)('real Next.js closed startup fixture (entirely synthetic)', () => {
    it('builds a tiny Next app, keeps it unreachable without a permit, then runs it on loopback with workers paused', async () => {
        const root = mkdtempSync(join(tmpdir(), 'mrnode-recovery-next-'));
        let child: ChildProcess | null = null;
        let traffic:ReturnType<typeof createRecoveryTrafficGate>|null=null;
        let supervisor:ReturnType<typeof createGuardedRuntimeSupervisor>|null=null;
        try {
            const marker = join(root, 'runtime-marker');
            mkdirSync(join(root, 'app/api/probe'),{recursive:true});
            symlinkSync(resolve('node_modules'), join(root, 'node_modules'), 'dir');
            writeFileSync(join(root, 'package.json'), JSON.stringify({ name:'recovery-next-fixture', private:true, dependencies:{ next:'16.1.1', react:'19.2.3', 'react-dom':'19.2.3' } }));
            writeFileSync(join(root, 'app/layout.js'), 'export default function Layout({children}){return <html><body>{children}</body></html>}');
            writeFileSync(join(root, 'app/page.js'), 'export const dynamic="force-dynamic";export default function Page(){return <main>synthetic recovery ready</main>}');
            writeFileSync(join(root,'app/api/probe/route.js'),`export async function POST(req){return Response.json({text:await req.text(),host:req.headers.get('x-forwarded-host'),proto:req.headers.get('x-forwarded-proto'),forwarded:req.headers.get('forwarded')})}`);
            writeFileSync(join(root, 'instrumentation.js'), `export async function register(){
                if(process.env.NEXT_RUNTIME==='nodejs' && process.env.NEXT_PHASE!=='phase-production-build' && process.env.QA_RUNTIME_MARKER){
                    const fs=await import('node:fs');
                    fs.writeFileSync(process.env.QA_RUNTIME_MARKER,JSON.stringify({workersPaused:process.env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS==='1',bound:process.env.DATABASE_URL==='postgresql://synthetic:fake@target.invalid/demo?sslmode=require&sslaccept=strict'}));
                }
            }`);
            const runtimeEnv: NodeJS.ProcessEnv = {
                NODE_ENV:'production', PATH:process.env.PATH, HOME:root, NEXT_TELEMETRY_DISABLED:'1',
                DATABASE_URL:'postgresql://synthetic:fake@target.invalid/demo?sslmode=require&sslaccept=strict',
                QA_RUNTIME_MARKER:marker,
            };
            const buildEnv = {...runtimeEnv};
            delete buildEnv.QA_RUNTIME_MARKER;
            const build = spawnSync(process.execPath, [resolve('node_modules/next/dist/bin/next'), 'build', '--webpack'], {
                cwd:root, env:buildEnv, encoding:'utf8', timeout:120_000, maxBuffer:2*1024*1024,
            });
            expect(build.status, (build.stdout + build.stderr).slice(-5000)).toBe(0);
            expect(existsSync(marker)).toBe(false);
            const port = await unusedLoopbackPort();
            const { publicKey, privateKey } = generateKeyPairSync('ed25519');
            const gate = createRecoveryNextLaunchGate({
                scope:{ installationId:'qa', operationId:'fixture', revision:5, deploymentId:'fake-deployment', databaseId:'target' },
                appDirectory:root, localPort:port, runtimeEnv,
                operatorPublicKey:publicKey.export({ type:'spki',format:'pem' }).toString(),
            });
            const address = `http://127.0.0.1:${port}`;
            const publicPort=await unusedLoopbackPort();
            traffic=createRecoveryTrafficGate({
                challenge:gate.challenge,publicHost:`127.0.0.1:${publicPort}`,publicProtocol:'http',localPort:port,
                operatorPublicKey:publicKey.export({type:'spki',format:'pem'}).toString(),
                preconfirmProof:{path:'/api/internal/recovery/runtime-proof',authorizationToken:'p'.repeat(48)},
                verifyPrivateReadiness:async()=>{
                    const proof=JSON.parse(readFileSync(marker,'utf8'));
                    return proof.workersPaused===true && proof.bound===true;
                },
            });
            traffic.server.listen(publicPort,'127.0.0.1');
            await once(traffic.server,'listening');
            const ingress=`http://127.0.0.1:${publicPort}`;
            expect((await fetch(ingress+'/__mrnode_recovery_health')).status).toBe(200);
            expect((await fetch(ingress)).status).toBe(503);
            expect((await fetch(ingress+'/api/probe',{method:'POST',body:'fictional'})).status).toBe(503);
            expect(gate.release({expiresAt:Date.now()+1000,signature:'bad'})).toBeNull();
            await expect(fetch(address,{signal:AbortSignal.timeout(500)})).rejects.toThrow();
            expect(existsSync(marker)).toBe(false);
            expect(matchesExpectedRuntimeUrl(gate.challenge, runtimeEnv.DATABASE_URL!)).toBe(true);
            const expiresAt = Date.now()+10_000;
            const signature = sign(null,recoveryLaunchPermitBytes(gate.challenge,expiresAt),privateKey).toString('base64');
            child = gate.release({expiresAt,signature});
            expect(child).not.toBeNull();
            expect(traffic.attachChild(child!)).toBe(true);
            expect(await traffic.admit({expiresAt,signature})).toBe(false);
            expect(gate.release({expiresAt,signature})).toBeNull();
            let html = '';
            for (let i=0;i<60;i++) {
                try { html = await (await fetch(address,{signal:AbortSignal.timeout(500)})).text(); break; }
                catch { if (child!.exitCode !== null) break; await delay(250); }
            }
            expect(html).toContain('synthetic recovery ready');expect(traffic.markPrivateReady()).toBe(true);
            expect(JSON.parse(readFileSync(marker,'utf8'))).toEqual({workersPaused:true,bound:true});
            expect((await fetch(ingress)).status).toBe(503);
            const trafficExpiry=Date.now()+10_000;
            const trafficSignature=sign(null,recoveryTrafficPermitBytes(gate.challenge,trafficExpiry),privateKey).toString('base64');
            expect(await traffic.admit({expiresAt:trafficExpiry,signature:trafficSignature})).toBe(true);
            expect((await fetch(ingress)).status).toBe(503);expect(traffic.confirmDurable()).toBe(true);
            expect(await (await fetch(ingress)).text()).toContain('synthetic recovery ready');
            const api=await fetch(ingress+'/api/probe',{method:'POST',body:'fictional',
                headers:{'x-forwarded-host':'attacker.invalid','x-forwarded-proto':'https','forwarded':'host=attacker.invalid'}});
            expect(api.status).toBe(200);
            expect(await api.json()).toEqual({text:'fictional',host:`127.0.0.1:${publicPort}`,proto:'http',forwarded:null});
            const wrongHost=await new Promise<number>((resolve,reject)=>{
                get(ingress,{headers:{host:'attacker.invalid'}},res=>{res.resume();resolve(res.statusCode??0);}).on('error',reject);
            });
            expect(wrongHost).toBe(400);
            const childExit=once(child!,'exit');
            child!.kill('SIGTERM');
            await childExit;
            expect((await fetch(ingress)).status).toBe(503);
            // Full standalone guarded supervisor with real built Next fixture.
            // Provider identity and signed operator responses are synthetic;
            // web/loopback/maintenance behavior is real.
            const supervisorPort=await unusedLoopbackPort(),supervisorLocalPort=await unusedLoopbackPort(),supervisorMarker=join(root,'supervisor-marker');
            const installationId='11111111-1111-4111-8111-111111111111',operationId='22222222-2222-4222-8222-222222222222';
            const newEnv={...runtimeEnv,RENDER:'true',RENDER_SERVICE_ID:'srv-fixture',RENDER_INSTANCE_ID:'srv-fixture-instance-new',RENDER_GIT_COMMIT:'a'.repeat(40),
                MRNODE_RECOVERY_BOOTSTRAP_TOKEN:'b'.repeat(64),MRNODE_RECOVERY_RUNTIME_PROOF_ENABLED:'1',
                MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS:'1',MRNODE_RECOVERY_RUNTIME_PROOF_TOKEN:'p'.repeat(48),
                MRNODE_RECOVERY_RUNTIME_PROOF_HMAC_KEY:'d'.repeat(64),MRNODE_RECOVERY_RUNTIME_EXPECTED_CLUSTER:'123456789',
                MRNODE_DATABASE_BACKUP_ENTRY_ID:'target',QA_RUNTIME_MARKER:supervisorMarker};
            let readyCalls=0,launchCalls=0,trafficCalls=0,confirmCalls=0;
            supervisor=createGuardedRuntimeSupervisor({runtimeEnv:newEnv,installationId,appDirectory:root,localPort:supervisorLocalPort,
                publicHost:`127.0.0.1:${supervisorPort}`,healthHost:'health.fixture.invalid',publicProtocol:'http',operatorOrigin:'https://operator.fixture.invalid',
                operatorPublicKey:publicKey.export({type:'spki',format:'pem'}).toString(),pollIntervalMs:50,
                verifyPrivateReadiness:async()=>existsSync(supervisorMarker)&&JSON.parse(readFileSync(supervisorMarker,'utf8')).workersPaused===true,
                bootstrapClient:async request=>{
                    const result={installationId,operationId,deploymentId:'dep-fixture',databaseId:'target',instanceId:request.instanceId,nonce:request.nonce,
                        databaseBinding:request.databaseBinding,launchRevision:4,expiresAt:Date.now()+15000};
                    return {...result,signature:sign(null,runtimeBootstrapPermitBytes(result),privateKey).toString('base64')};
                },
                openClient:{
                    ready:async()=>++readyCalls>1,
                    launch:async waiting=>{launchCalls++;const expiresAt=Date.now()+15000;return {expiresAt,signature:sign(null,recoveryLaunchPermitBytes(waiting.challenge,expiresAt),privateKey).toString('base64')};},
                    traffic:async waiting=>{trafficCalls++;const expiresAt=Date.now()+15000;return {expiresAt,signature:sign(null,recoveryTrafficPermitBytes(waiting.challenge,expiresAt),privateKey).toString('base64')};},
                    confirm:async()=>{confirmCalls++;return true;},
                }});
            supervisor.server.listen(supervisorPort,'127.0.0.1');await once(supervisor.server,'listening');
            const guardedIngress=`http://127.0.0.1:${supervisorPort}`;
            expect((await fetch(guardedIngress+'/__mrnode_recovery_health')).status).toBe(200);
            expect((await fetch(guardedIngress)).status).toBe(503);
            expect((await fetch(guardedIngress+'/api/probe',{method:'POST',body:'before'})).status).toBe(503);
            expect(existsSync(supervisorMarker)).toBe(false);
            expect(await supervisor.start()).toBe(true);
            expect(launchCalls).toBe(1);expect(trafficCalls).toBe(1);expect(confirmCalls).toBe(1);
            expect((await fetch(guardedIngress)).status).toBe(200);
            expect(await (await fetch(guardedIngress)).text()).toContain('synthetic recovery ready');
            expect(JSON.parse(readFileSync(supervisorMarker,'utf8'))).toEqual({workersPaused:true,bound:true});
            supervisor.stop();
            expect((await fetch(guardedIngress)).status).toBe(503);
        } finally {
            if(supervisor){supervisor.stop();supervisor.server.closeAllConnections();await new Promise<void>(resolve=>supervisor!.server.close(()=>resolve()));}
            if(traffic){traffic.stop();traffic.server.closeAllConnections();await new Promise<void>(resolve=>traffic!.server.close(()=>resolve()));}
            if (child && child.exitCode === null && child.signalCode === null) {
                const exited = once(child,'exit');
                child.kill('SIGTERM');
                await Promise.race([exited,delay(3000)]);
                if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
            }
            rmSync(root,{recursive:true,force:true});
        }
    },150_000);
});
