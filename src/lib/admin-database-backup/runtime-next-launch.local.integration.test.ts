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
                    fs.writeFileSync(process.env.QA_RUNTIME_MARKER,JSON.stringify({workersPaused:process.env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS==='1',bound:process.env.DATABASE_URL==='postgresql://synthetic:fake@target.invalid/demo'}));
                }
            }`);
            const runtimeEnv: NodeJS.ProcessEnv = {
                NODE_ENV:'production', PATH:process.env.PATH, HOME:root, NEXT_TELEMETRY_DISABLED:'1',
                DATABASE_URL:'postgresql://synthetic:fake@target.invalid/demo',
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
            expect(html).toContain('synthetic recovery ready');
            expect(JSON.parse(readFileSync(marker,'utf8'))).toEqual({workersPaused:true,bound:true});
            expect((await fetch(ingress)).status).toBe(503);
            const trafficExpiry=Date.now()+10_000;
            const trafficSignature=sign(null,recoveryTrafficPermitBytes(gate.challenge,trafficExpiry),privateKey).toString('base64');
            expect(await traffic.admit({expiresAt:trafficExpiry,signature:trafficSignature})).toBe(true);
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
        } finally {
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
