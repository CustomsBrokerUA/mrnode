// @vitest-environment node
import { generateKeyPairSync } from 'node:crypto';
import { expect,it,vi } from 'vitest';
import { createRecoveryLaunchGate } from './runtime-launch-gate';
import { issueRuntimeLaunchPermit } from './runtime-release-authority';

function fixture(){
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const scope={installationId:'fixture',operationId:'operation',revision:4,deploymentId:'deploy',databaseId:'target'};
    const runtimeEnv:NodeJS.ProcessEnv={NODE_ENV:'test',DATABASE_URL:'postgresql://fake@target.invalid/demo'};
    const launch=vi.fn(()=>true);
    const gate=createRecoveryLaunchGate({scope,runtimeEnv,operatorPublicKey:publicKey.export({type:'spki',format:'pem'}).toString(),launch});
    const claim={operationId:scope.operationId,claimId:'claim',state:{phase:'open-target' as const,
        originalId:'source',targetId:'target',activeId:'target',revision:4,expectedWorkerCount:1 as const},previousDeploymentId:'deploy'};
    let targetClosed=true;
    const observe=vi.fn(async()=>({deploymentId:'deploy',databaseId:'target',exclusiveDirectBinding:true,accessVerified:true,
        oldRuntimeClosed:true,targetRuntimeClosed:targetClosed,workerCount:0}));
    const open=vi.fn(async()=>{targetClosed=false;});
    const reserve=vi.fn(async()=>true);
    const input={registry:{reserveRuntimeLaunch:reserve},claim,installationId:scope.installationId,challenge:gate.challenge,
        expectedRuntimeUrl:runtimeEnv.DATABASE_URL!,operatorPrivateKey:privateKey.export({type:'pkcs8',format:'pem'}).toString(),
        observe,openExactRuntimeRole:open};
    return {input,gate,launch,reserve,observe,open};
}
it('does not reserve or open after wrong physical evidence or an unrelated claim',async()=>{
    const f=fixture();
    expect(await issueRuntimeLaunchPermit({...f.input,challenge:{...f.gate.challenge,revision:3}})).toBeNull();
    f.observe.mockResolvedValueOnce({...await f.observe(),exclusiveDirectBinding:false});
    expect(await issueRuntimeLaunchPermit(f.input)).toBeNull();
    expect(f.reserve).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
});
it('never opens when reservation fails or source fence is lost after reservation',async()=>{
    const a=fixture();a.reserve.mockResolvedValueOnce(false);
    expect(await issueRuntimeLaunchPermit(a.input)).toBeNull();
    expect(a.open).not.toHaveBeenCalled();
    const b=fixture();const evidence=await b.observe();
    b.observe.mockResolvedValueOnce(evidence).mockResolvedValueOnce({...evidence,oldRuntimeClosed:false});
    expect(await issueRuntimeLaunchPermit(b.input)).toBeNull();
    expect(b.reserve).toHaveBeenCalledOnce();
    expect(b.open).not.toHaveBeenCalled();
});
it('does not sign if role opening becomes uncertain or post-open proof changes',async()=>{
    const a=fixture();a.open.mockRejectedValueOnce(new Error('uncertain'));
    expect(await issueRuntimeLaunchPermit(a.input)).toBeNull();
    expect(a.reserve).toHaveBeenCalledOnce();
    expect(a.launch).not.toHaveBeenCalled();
    const b=fixture();const evidence=await b.observe();
    b.observe.mockResolvedValueOnce(evidence).mockResolvedValueOnce(evidence)
        .mockResolvedValueOnce({...evidence,targetRuntimeClosed:false,workerCount:1});
    expect(await issueRuntimeLaunchPermit(b.input)).toBeNull();
    expect(b.open).toHaveBeenCalledOnce();
    expect(b.launch).not.toHaveBeenCalled();
});
it('verifies the actual single-use permit only after positive open evidence',async()=>{
    const f=fixture();
    const permit=await issueRuntimeLaunchPermit(f.input);
    expect(permit).not.toBeNull();
    expect(f.launch).not.toHaveBeenCalled();
    expect(f.gate.release(permit!)).toBe(true);
    expect(f.gate.release(permit!)).toBeNull();
    expect(f.launch).toHaveBeenCalledOnce();
});
