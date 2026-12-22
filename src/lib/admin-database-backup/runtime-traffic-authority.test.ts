// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {generateKeyPairSync,verify} from 'node:crypto';
import {createRecoveryLaunchGate} from './runtime-launch-gate';
import {recoveryTrafficPermitBytes} from './runtime-traffic-gate';
import {issueRuntimeTrafficPermit} from './runtime-traffic-authority';
const state={phase:'open-target' as const,originalId:'old',activeId:'target',targetId:'target',revision:4,expectedWorkerCount:0 as const};
function fixture(){
    const keys=generateKeyPairSync('ed25519'),runtimeEnv:NodeJS.ProcessEnv={NODE_ENV:'test',DATABASE_URL:'postgresql://fake@target.invalid/demo'};
    const scope={installationId:'fixture-install',operationId:'fixture-operation',revision:4,deploymentId:'deploy',databaseId:'target'};
    const gate=createRecoveryLaunchGate({scope,runtimeEnv,operatorPublicKey:keys.publicKey.export({type:'spki',format:'pem'}).toString(),launch:async()=>true});
    const reserveRuntimeTraffic=vi.fn(async()=>true),observe=vi.fn(async()=>({deploymentId:'deploy',databaseId:'target',exclusiveDirectBinding:true,accessVerified:true,
        oldRuntimeClosed:true,targetRuntimeOpen:true,privateRuntimeReady:true,workerCount:0}));
    const input={registry:{reserveRuntimeTraffic},claim:{operationId:scope.operationId,claimId:'claim',state,previousDeploymentId:'deploy'},
        installationId:scope.installationId,challenge:gate.challenge,expectedRuntimeUrl:runtimeEnv.DATABASE_URL!,operatorPrivateKey:keys.privateKey.export({type:'pkcs8',format:'pem'}).toString(),observe};
    return {keys,gate,reserveRuntimeTraffic,observe,input};
}
it('signs only exact already-open privately ready runtime after unique durable grant',async()=>{
    const f=fixture(),permit=await issueRuntimeTrafficPermit(f.input);
    expect(permit).not.toBeNull();expect(f.reserveRuntimeTraffic).toHaveBeenCalledWith('claim',f.gate.challenge);
    expect(verify(null,recoveryTrafficPermitBytes(f.gate.challenge,permit!.expiresAt),f.keys.publicKey,Buffer.from(permit!.signature,'base64'))).toBe(true);
    f.reserveRuntimeTraffic.mockResolvedValueOnce(false);
    expect(await issueRuntimeTrafficPermit(f.input)).toBeNull();
});
it('denies private readiness/authority loss before or after claim, wrong worker count or binding',async()=>{
    const f=fixture();f.observe.mockResolvedValueOnce({...await f.observe(),privateRuntimeReady:false});
    expect(await issueRuntimeTrafficPermit(f.input)).toBeNull();expect(f.reserveRuntimeTraffic).not.toHaveBeenCalled();
    f.observe.mockResolvedValueOnce({...await f.observe(),workerCount:1});
    expect(await issueRuntimeTrafficPermit(f.input)).toBeNull();
    expect(await issueRuntimeTrafficPermit({...f.input,expectedRuntimeUrl:'postgresql://fake@wrong.invalid/demo'})).toBeNull();
    const good=await f.observe();f.observe.mockResolvedValueOnce(good).mockResolvedValueOnce({...good,accessVerified:false});
    expect(await issueRuntimeTrafficPermit(f.input)).toBeNull();expect(f.reserveRuntimeTraffic).toHaveBeenCalledOnce();
});
