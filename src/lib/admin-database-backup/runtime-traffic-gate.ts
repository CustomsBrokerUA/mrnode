import 'server-only';
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';
import { createServer, request, type IncomingHttpHeaders, type ClientRequest, type ServerResponse } from 'node:http';
import type { ChildProcess } from 'node:child_process';
import type { RecoveryLaunchChallenge, RecoveryLaunchPermit } from './runtime-launch-gate';

/** Distinct domain: a permit to start a loopback process never authorizes
 * public traffic. The independent operator signs only after checking the
 * live runtime and exact opened role, not the maintenance health endpoint. */
export function recoveryTrafficPermitBytes(challenge:RecoveryLaunchChallenge,expiresAt:number):Buffer {
    return Buffer.from(JSON.stringify([challenge.authSecretFingerprint?'MRNODE_EMERGENCY_RECOVERY_TRAFFIC_V1':'MRNODE_RECOVERY_TRAFFIC_V1',challenge.installationId,
        challenge.operationId,challenge.revision,challenge.deploymentId,challenge.databaseId,
        challenge.nonce,challenge.databaseBinding,...(challenge.authSecretFingerprint?[challenge.authSecretFingerprint]:[]),expiresAt]),'utf8');
}

import { recoveryProofPath, recoveryPrivateReadyPath, validRecoveryProofToken } from './runtime-proof-shared';
const healthPath='/__mrnode_recovery_health';
export type RecoveryProofConfig={path:string;authorizationToken:string};
export function validRecoveryProofConfig(proof:RecoveryProofConfig|undefined):proof is RecoveryProofConfig{
    return !!proof&&proof.path===recoveryProofPath&&validRecoveryProofToken(proof.authorizationToken);
}
const hopHeaders=new Set(['connection','keep-alive','proxy-authenticate','proxy-authorization',
    'te','trailer','transfer-encoding','upgrade','proxy-connection']);
function cleanHeaders(headers:IncomingHttpHeaders){
    const excluded=new Set(hopHeaders);
    const connection=headers.connection;
    if(typeof connection==='string')for(const token of connection.split(','))excluded.add(token.trim().toLowerCase());
    const clean:IncomingHttpHeaders={};
    for(const [name,value] of Object.entries(headers)){
        if(!excluded.has(name.toLowerCase()) && !name.toLowerCase().startsWith('x-forwarded-')
            && name.toLowerCase()!=='forwarded' && value!==undefined)clean[name]=value;
    }
    return clean;
}
function maintenance(res:ServerResponse){
    res.writeHead(503,{'content-type':'text/plain; charset=utf-8','cache-control':'no-store','retry-after':'30'});
    res.end('MRNode temporarily unavailable. Try again later.');
}

/** Opt-in isolated HTTP/1 supervisor, not wired to a public production start
 * command. Its control methods are not HTTP endpoints. The provider health
 * route only proves the supervisor is alive; it is never database readiness.
 * Next must listen exclusively on loopback. After signed launch and readiness
 * only a private proof alias is allowed, then final proof after TRAFFIC. No
 * ordinary ingress until durable confirmation. Caller must arrange exclusive deployment/
 * control authority, trusted ingress host/protocol and worker opening.
 * WebSocket/CONNECT not supported; test real application needs before use. */
export function createRecoveryTrafficGate(input:{
    challenge:RecoveryLaunchChallenge;
    publicHost:string;
    healthHost?:string;
    publicProtocol:'http'|'https';
    localPort:number;
    operatorPublicKey:string;
    verifyPrivateReadiness(signal:AbortSignal):Promise<boolean>;
    preconfirmProof:RecoveryProofConfig;
}){
    const challenge=Object.freeze({...input.challenge});
    const {publicHost,publicProtocol,localPort}=input;
    const healthHost=input.healthHost??publicHost;
    if(!/^[a-zA-Z0-9.-]+(?::[0-9]{1,5})?$/.test(publicHost) || !/^[a-zA-Z0-9.-]+(?::[0-9]{1,5})?$/.test(healthHost) ||
        !['http','https'].includes(publicProtocol) ||
        !Number.isSafeInteger(localPort)||localPort<1024||localPort>65535)throw new Error('Recovery ingress configuration invalid');
    const proof=input.preconfirmProof;
    if(!validRecoveryProofConfig(proof))throw new Error('Recovery confirmation proof configuration invalid');
    const proofPath=proof.path,proofAuth=createHash('sha256').update('Bearer '+proof.authorizationToken).digest();
    const proofRequest=(req:import('node:http').IncomingMessage,path:string)=>req.method==='GET'&&!req.headers['transfer-encoding']&&
        (!req.headers['content-length']||req.headers['content-length']==='0')&&
        req.url?.startsWith(path+'?nonce=')===true&&/^[a-f0-9]{64}$/.test(req.url.slice(path.length+7))&&
        typeof req.headers.authorization==='string'&&timingSafeEqual(createHash('sha256').update(req.headers.authorization).digest(),proofAuth);
    const key=createPublicKey(input.operatorPublicKey);
    if(key.asymmetricKeyType!=='ed25519')throw new Error('Recovery ingress configuration invalid');
    let child:ChildProcess|null=null,privateReady=false,proofAdmitted=false,publicOpened=false,stopped=false,admitting=false;
    const active=new Set<ClientRequest>();
    function stop(){
        stopped=true;privateReady=false;proofAdmitted=false;publicOpened=false;
        for(const pending of active)pending.destroy();
        active.clear();
    }
    function live(){
        return !!child && child.pid!==undefined && child.exitCode===null && child.signalCode===null && !child.killed;
    }
    const server=createServer((req,res)=>{
        // Health is NEITHER application readiness nor a private control channel.
        if(req.method==='GET'&&req.url===healthPath){
            if(req.headers.host!==healthHost&&req.headers.host!==publicHost){res.writeHead(400,{'Cache-Control':'no-store'});res.end();return;}
            res.writeHead(200,{'content-type':'text/plain','cache-control':'no-store'});
            res.end('supervisor alive');return;
        }
        if(stopped||!live())return maintenance(res);
        const isPrivate=privateReady&&!proofAdmitted&&!admitting&&!publicOpened&&proofRequest(req,recoveryPrivateReadyPath);
        const isProof=proofAdmitted&&!publicOpened&&proofRequest(req,proofPath);
        if(!publicOpened&&!isPrivate&&!isProof)return maintenance(res);
        if((req.url?.startsWith(proofPath)||req.url?.startsWith(recoveryPrivateReadyPath))&&!isPrivate&&!isProof){
            res.writeHead(404,{'Cache-Control':'no-store'});res.end();return;
        }
        if(req.headers.host!==publicHost||!req.url?.startsWith('/')||req.url.startsWith('//')||
            req.url.includes('\\')||req.headers.upgrade||req.method==='CONNECT'){
            res.writeHead(400,{'cache-control':'no-store'});res.end();return;
        }
        const headers=cleanHeaders(req.headers);
        headers.host=publicHost;headers['x-forwarded-host']=publicHost;headers['x-forwarded-proto']=publicProtocol;
        const upstream=request({hostname:'127.0.0.1',port:localPort,path:isPrivate?proofPath+req.url!.slice(recoveryPrivateReadyPath.length):req.url,method:req.method,headers},reply=>{
            if(stopped){reply.destroy();res.destroy();return;}
            res.writeHead(reply.statusCode??502,cleanHeaders(reply.headers));
            reply.on('error',()=>res.destroy());
            reply.pipe(res);
        });
        active.add(upstream);
        upstream.on('close',()=>active.delete(upstream));
        upstream.on('error',()=>{if(!res.headersSent)maintenance(res);else res.destroy();});
        upstream.setTimeout(60_000,()=>upstream.destroy());
        req.on('aborted',()=>upstream.destroy());
        res.on('close',()=>{if(!res.writableFinished)upstream.destroy();});
        req.pipe(upstream);
    });
    // Never tunnel arbitrary destinations or allow upgrades to bypass control.
    server.on('connect',(_req,socket)=>socket.destroy());
    server.on('upgrade',(_req,socket)=>socket.destroy());
    return {
        server,
        /** Trusted process launcher only. Never accepts PID from the web. */
        attachChild(process:ChildProcess){
            if(child||stopped||!process.pid||process.exitCode!==null||process.signalCode!==null)return false;
            child=process;
            child.once('exit',stop);child.once('error',stop);
            return true;
        },
        /** Trusted supervisor calls only after signed launch and local readiness. */
        markPrivateReady():boolean{
            if(stopped||!live()||privateReady||proofAdmitted||publicOpened)return false;
            privateReady=true;return true;
        },
        async admit(permit:RecoveryLaunchPermit):Promise<boolean>{
            const now=Date.now();
            if(stopped||!privateReady||proofAdmitted||admitting||!live()||!Number.isSafeInteger(permit?.expiresAt)||
                permit.expiresAt<=now||permit.expiresAt-now>30_000||
                typeof permit.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(permit.signature))return false;
            try{
                const bytes=Buffer.from(permit.signature,'base64');
                if(bytes.toString('base64')!==permit.signature||
                    !verify(null,recoveryTrafficPermitBytes(challenge,permit.expiresAt),key,bytes))return false;
                // Prevent concurrent/repeated authorization. A failed signed
                // attempt permanently stops this launcher; reconcile separately.
                admitting=true;
                const controller=new AbortController();
                let timer:ReturnType<typeof setTimeout>|undefined;
                let ready=false;
                try{
                    ready=await Promise.race([
                        input.verifyPrivateReadiness(controller.signal),
                        new Promise<boolean>(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(false);},
                            Math.max(1,Math.min(5000,permit.expiresAt-Date.now())));}),
                    ]);
                }finally{if(timer)clearTimeout(timer);controller.abort();}
                if(ready!==true || stopped || !live() ||
                    Date.now()>=permit.expiresAt){stop();return false;}
                privateReady=false;proofAdmitted=true;return true;
            }catch{stop();return false;}
        },
        /** Trusted supervisor only, after the exact positive durable confirmation. */
        confirmDurable():boolean{
            if(stopped||!proofAdmitted||publicOpened||!live())return false;
            publicOpened=true;return true;
        },
        stop,
    };
}
