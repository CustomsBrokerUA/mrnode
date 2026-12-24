import 'server-only';
import {createServer} from 'node:http';
import type {ChildProcess} from 'node:child_process';
import {createPublicKey} from 'node:crypto';
import {createRenderBootstrapRequest,verifyRuntimeBootstrap} from './runtime-bootstrap';
import {createRuntimeBootstrapClient} from './runtime-bootstrap-transport';
import {createRuntimeOpenClient,type RuntimeOpenTiming} from './runtime-open-transport';
import {createRecoveryNextLaunchGate} from './runtime-launch-gate';
import {createRecoveryTrafficGate,validRecoveryProofConfig} from './runtime-traffic-gate';
import {parseRecoveryProofConfig,recoveryProofPath} from './runtime-proof-shared';
const health='/__mrnode_recovery_health';
const delay=(ms:number,signal:AbortSignal)=>new Promise<void>(resolve=>{
    const stop=()=>{clearTimeout(timer);resolve();};const timer=setTimeout(()=>{signal.removeEventListener('abort',stop);resolve();},ms);
    signal.addEventListener('abort',stop,{once:true});
});
/** Standalone recovery runtime supervisor. The public health endpoint is
 * liveness only, available before any application DB import or Next launch.
 * This is not default npm start and not broadly exposed by this module.
 * Hosted operator must supply independent private readiness and exact binding.
 * No repeated irreversible launch/traffic requests; close ingress on uncertainty. */
export function createGuardedRuntimeSupervisor(input:{
    runtimeEnv:NodeJS.ProcessEnv;installationId:string;appDirectory:string;localPort:number;
    publicHost:string;healthHost?:string;publicProtocol:'http'|'https';operatorOrigin:string;operatorPublicKey:string;
    verifyPrivateReadiness(signal:AbortSignal):Promise<boolean>;
    bootstrapClient?:ReturnType<typeof createRuntimeBootstrapClient>;
    openClient?:ReturnType<typeof createRuntimeOpenClient>;
    openTiming?:RuntimeOpenTiming;
    pollIntervalMs?:number;
}){
    const env=Object.freeze({...input.runtimeEnv});
    const proof=parseRecoveryProofConfig(env);
    if(!proof)throw new Error('Guarded confirmation proof configuration unavailable');
    const preconfirmProof={path:recoveryProofPath,authorizationToken:proof.authorizationToken};
    if(!validRecoveryProofConfig(preconfirmProof))throw new Error('Guarded confirmation proof configuration invalid');
    const request=createRenderBootstrapRequest(env,input.installationId);
    if(!request)throw new Error('Guarded runtime configuration unavailable');
    const key=createPublicKey(input.operatorPublicKey);
    if(key.asymmetricKeyType!=='ed25519')throw new Error('Guarded runtime key invalid');
    const bootstrap=input.bootstrapClient??createRuntimeBootstrapClient({operatorOrigin:input.operatorOrigin,operatorPublicKey:key});
    if(!input.openClient&&!input.openTiming)throw new Error('Guarded confirmation timing unavailable');
    const open=input.openClient??createRuntimeOpenClient({operatorOrigin:input.operatorOrigin,timing:input.openTiming});
    const stopSignal=new AbortController();
    let gate:ReturnType<typeof createRecoveryTrafficGate>|null=null,child:ChildProcess|null=null,started=false;
    const stop=()=>{stopSignal.abort();gate?.stop();if(child&&child.exitCode===null&&!child.killed)child.kill('SIGTERM');};
    const server=createServer((req,res)=>{
        if(gate&&!stopSignal.signal.aborted){gate.server.emit('request',req,res);return;}
        if(req.method==='GET'&&req.url===health&&(req.headers.host===input.publicHost||req.headers.host===input.healthHost)){
            res.writeHead(200,{'Cache-Control':'no-store','Content-Type':'text/plain'});res.end('supervisor alive');return;
        }
        res.writeHead(503,{'Cache-Control':'no-store','Content-Type':'text/plain','Retry-After':'30'});res.end('MRNode temporarily unavailable.');
    });
    server.on('connect',(_req,socket)=>socket.destroy());server.on('upgrade',(_req,socket)=>socket.destroy());
    async function poll<T>(read:()=>Promise<T|null|false>,signal:AbortSignal):Promise<T|null>{
        while(!signal.aborted){
            const value=await read();
            if(value)return value;
            await delay(Math.max(50,Math.min(input.pollIntervalMs??5000,10000)),signal);
        }
        return null;
    }
    return {server,stop,async start(){
        if(started||stopSignal.signal.aborted)return false;started=true;
        const signal=AbortSignal.any([stopSignal.signal,AbortSignal.timeout(15*60*1000)]);
        let success=false;
        try{
            // Bootstrap polling is read-only until its one-time claim. Lost
            // bootstrap delivery cannot grant another process or open writes.
            const boot=await poll(()=>bootstrap(request,signal),signal);
            if(!boot||boot.databaseId!==proof.databaseId||!verifyRuntimeBootstrap({result:boot,request,operatorPublicKey:key}))return false;
            const launch=createRecoveryNextLaunchGate({scope:{installationId:boot.installationId,operationId:boot.operationId,revision:boot.launchRevision,
                deploymentId:boot.deploymentId,databaseId:boot.databaseId,...(boot.authSecretFingerprint?{authSecretFingerprint:boot.authSecretFingerprint}:{})},appDirectory:input.appDirectory,localPort:input.localPort,
                runtimeEnv:env,operatorPublicKey:input.operatorPublicKey});
            gate=createRecoveryTrafficGate({challenge:launch.challenge,publicHost:input.publicHost,healthHost:input.healthHost,publicProtocol:input.publicProtocol,localPort:input.localPort,
                operatorPublicKey:input.operatorPublicKey,verifyPrivateReadiness:input.verifyPrivateReadiness,preconfirmProof});
            const waiting={bootstrap:request,challenge:launch.challenge};
            if(!await poll(async()=>await open.ready(waiting,signal)?true:null,signal))return false;
            const launchPermit=await open.launch(waiting,signal); // once
            if(!launchPermit||signal.aborted)return false;
            child=launch.release(launchPermit);
            if(!child||!gate.attachChild(child))return false;
            if(!await poll(async()=>await input.verifyPrivateReadiness(signal)?true:null,signal)||signal.aborted||!gate.markPrivateReady())return false;
            const trafficPermit=await open.traffic(waiting,signal); // once
            if(!trafficPermit||signal.aborted||!await gate.admit(trafficPermit))return false;
            if(!await open.confirm(waiting,signal)||signal.aborted||!gate.confirmDurable())return false;
            success=true;return true;
        }catch{return false;}
        finally{if(!success)stop();}
    }};
}
