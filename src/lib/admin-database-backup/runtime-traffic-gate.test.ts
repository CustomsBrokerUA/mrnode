// @vitest-environment node
import { generateKeyPairSync,sign } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect,it,vi } from 'vitest';
import { createRecoveryLaunchGate,recoveryLaunchPermitBytes } from './runtime-launch-gate';
import { createRecoveryTrafficGate,recoveryTrafficPermitBytes } from './runtime-traffic-gate';

it('rejects launch permits, foreign and expired traffic grants, and permanently stops after negative readiness',async()=>{
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const pem=publicKey.export({type:'spki',format:'pem'}).toString();
    const gate=createRecoveryLaunchGate({scope:{installationId:'qa',operationId:'op',revision:2,deploymentId:'deploy',databaseId:'target'},
        runtimeEnv:{NODE_ENV:'test',DATABASE_URL:'postgresql://fake@target.invalid/demo'},operatorPublicKey:pem,launch:()=>true});
    const check=vi.fn(async()=>false);
    const traffic=createRecoveryTrafficGate({challenge:gate.challenge,publicHost:'localhost:12345',publicProtocol:'http',
        localPort:12346,operatorPublicKey:pem,verifyPrivateReadiness:check,preconfirmProof:{path:'/api/internal/recovery/runtime-proof',authorizationToken:'p'.repeat(48)}});
    const permit=(expiresAt=Date.now()+10000,challenge=gate.challenge)=>({expiresAt,
        signature:sign(null,recoveryTrafficPermitBytes(challenge,expiresAt),privateKey).toString('base64')});
    expect(await traffic.admit(permit())).toBe(false); // no child yet
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
    try{
        expect(traffic.attachChild(child)).toBe(true);expect(traffic.markPrivateReady()).toBe(true);
        const expiresAt=Date.now()+10000;
        const launchSignature=sign(null,recoveryLaunchPermitBytes(gate.challenge,expiresAt),privateKey).toString('base64');
        expect(await traffic.admit({expiresAt,signature:launchSignature})).toBe(false);
        expect(await traffic.admit(permit(Date.now()-1))).toBe(false);
        expect(await traffic.admit(permit(Date.now()+10000,{...gate.challenge,databaseId:'wrong'}))).toBe(false);
        expect(check).not.toHaveBeenCalled();
        expect(await traffic.admit(permit())).toBe(false);
        check.mockResolvedValue(true);
        expect(await traffic.admit(permit())).toBe(false);
        expect(check).toHaveBeenCalledOnce();
    }finally{
        traffic.stop();
        const ended=once(child,'exit');
        child.kill('SIGTERM');
        await ended;
    }
});
