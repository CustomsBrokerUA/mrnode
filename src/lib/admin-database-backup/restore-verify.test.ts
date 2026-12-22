// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createRestoreVerifyClient,createRestoreVerifyOperatorHandler} from './restore-verify-transport';
import {verifyAndRegisterRestoredCandidate} from './restore-verify-authority';
import {createRestoreVerifyController} from './restore-verify-controller';
import type {RestoreReservation,RestoredCandidateObservation} from './restore-request';
const installationId=randomUUID(),restoreId=randomUUID(),suffix=restoreId.replace(/-/g,'').slice(0,16);
const reservation:RestoreReservation={installationId,restoreId,receiptId:randomUUID(),catalogRevision:2,sourceEntryId:'source',
    targetEntryId:'restore-'+restoreId,ciphertextSha256:'a'.repeat(64),targetDatabase:'mrnode_restore_'+suffix,targetRole:'mrnode_restore_role_'+suffix};
const catalog={revision:3,activeDatabaseId:'source',entries:[{id:reservation.targetEntryId,state:'restored' as const,managed:true,revision:3,label:'Fixture',retentionHold:false}]};
const signal=new AbortController().signal,token='fictional-only-verify-token-0123456789abcdef',operatorOrigin='https://operator.fixture.invalid';
it('only registered exact result is accepted; wrong reservation or confirmation rejected',async()=>{
    const verify=vi.fn(async()=>true);
    const handle=createRestoreVerifyOperatorHandler({installationId,callerToken:token,verify});
    const client=createRestoreVerifyClient({installationId,callerToken:token,operatorOrigin,fetchImpl:(u,i)=>handle(new Request(u,i))});
    expect(await client(reservation,signal)).toBe(true);expect(verify).toHaveBeenCalledOnce();
    expect(await client({...reservation,targetRole:'existing'},signal)).toBe(false);
    const wrong=createRestoreVerifyClient({installationId,callerToken:token,operatorOrigin,fetchImpl:async()=>Response.json({status:'registered',restoreId:randomUUID()})});
    expect(await wrong(reservation,signal)).toBe(false);expect(verify).toHaveBeenCalledOnce();
});
it('operator requires a durable exact target and independent verification, never uses a browser proof',async()=>{
    const target={resource:'isolated',database:reservation.targetDatabase,role:reservation.targetRole};
    const pendingTarget=vi.fn(async()=>target);
    const observation={targetResource:'isolated',targetDatabase:reservation.targetDatabase} as RestoredCandidateObservation;
    const observe=vi.fn(async()=>observation);
    const registerVerifiedCandidate=vi.fn(async()=>catalog);
    const args={registry:{pendingTarget,registerVerifiedCandidate},reservation,observe,signal};
    expect(await verifyAndRegisterRestoredCandidate(args)).toBe(true);
    expect(observe).toHaveBeenCalledWith(target,reservation,signal);
    observe.mockResolvedValueOnce({...observation,targetResource:'wrong'});
    expect(await verifyAndRegisterRestoredCandidate(args)).toBe(false);
    expect(registerVerifiedCandidate).toHaveBeenCalledOnce();
    pendingTarget.mockResolvedValueOnce(null as never);expect(await verifyAndRegisterRestoredCandidate(args)).toBe(false);
    expect(observe).toHaveBeenCalledTimes(2);
});
const origin='https://app.fixture.invalid',owner={id:'fixture',email:'owner@example.invalid',sessionVersion:1};
function setup(){
    const pendingVerification=vi.fn(async()=>reservation),verify=vi.fn(async()=>true);
    const currentOwner=vi.fn(async()=>owner);
    const read=vi.fn(async()=>({revision:3,catalog,operation:null}));
    const reauthenticate=vi.fn(async(input:any,dispatch:any)=>({status:'submitted' as const,result:await dispatch(input.command,owner)}));
    const handle=createRestoreVerifyController({trustedOrigin:origin,registry:{pendingVerification},readRegistry:{read},reauthenticate,currentOwner,verify});
    const request=(body:unknown={catalogRevision:2,password:'fixture'})=>new Request(origin+'/verify',{method:'POST',headers:{Origin:origin,'content-type':'application/json'},body:JSON.stringify(body)});
    return {handle,request,pendingVerification,verify,currentOwner,read};
}
it('cabinet returns success only after independent exact catalog confirmation',async()=>{
    const f=setup();expect((await f.handle(f.request())).status).toBe(200);
    expect(f.pendingVerification).toHaveBeenCalledWith({owner,catalogRevision:2});
    expect(f.verify).toHaveBeenCalledOnce();
    f.read.mockResolvedValueOnce({revision:3,catalog:{...catalog,activeDatabaseId:reservation.targetEntryId},operation:null});
    expect((await f.handle(f.request())).status).toBe(503);
    f.currentOwner.mockResolvedValueOnce({...owner,sessionVersion:2});expect((await f.handle(f.request())).status).toBe(503);
    expect((await f.handle(f.request({catalogRevision:2,password:'fixture',targetResource:'fake'}))).status).toBe(400);
});
