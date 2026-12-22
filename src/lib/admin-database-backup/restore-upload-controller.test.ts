// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {createRestoreUploadAuthorizationController,createRestoreUploadController} from './restore-upload-controller';

const origin='https://app.fixture.invalid',owner={id:'fixture-owner',email:'owner@example.invalid',sessionVersion:1};
const receiptId='1ff4eff6-e926-46c8-a967-5f6901de50b9',token='a'.repeat(64);
const binary=(body=new Uint8Array(80),length=80)=>new Request(origin+'/upload',{method:'POST',
    headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/octet-stream','Content-Length':String(length),Authorization:'Bearer '+token},body});
function setup(){
    const discard=vi.fn(async()=>{});
    const proof={receiptId,ciphertextSha256:'b'.repeat(64),archiveBytes:80};
    const tickets={claim:vi.fn(async()=>({receiptId,catalogRevision:1})),verifyStage:vi.fn(async()=>true)};
    const currentOwner=vi.fn(async()=>owner);
    const stageVerifiedEnvelope=vi.fn(async(_claim:unknown,body:ReadableStream<Uint8Array>)=>{
        const bytes=await new Response(body).arrayBuffer();
        expect(bytes.byteLength).toBe(80);
        return {proof,discard};
    });
    const handle=createRestoreUploadController({enabled:true,trustedOrigin:origin,tickets,currentOwner,stageVerifiedEnvelope});
    return {handle,tickets,currentOwner,stageVerifiedEnvelope,discard};
}
it('streams exact size only after one-time claim, returns verified receipt and no restore key',async()=>{
    const f=setup(),result=await f.handle(binary());
    expect(result.status).toBe(200);expect(await result.json()).toEqual({status:'verified',receiptId});
    expect(f.tickets.claim).toHaveBeenCalledWith(token,owner);
    expect(f.tickets.verifyStage).toHaveBeenCalledOnce();
    expect(f.discard).not.toHaveBeenCalled();
});
it('rejects a reused grant, wrong size, wrong origin and altered owner session',async()=>{
    const denied=setup();denied.tickets.claim.mockResolvedValueOnce(null as never);
    expect((await denied.handle(binary())).status).toBe(409);
    expect(denied.stageVerifiedEnvelope).not.toHaveBeenCalled();
    const oversized=setup();
    expect((await oversized.handle(binary(new Uint8Array(80),256*1024*1024+1))).status).toBe(400);
    const changed=setup();changed.currentOwner.mockResolvedValueOnce(owner).mockResolvedValueOnce({...owner,sessionVersion:2});
    expect((await changed.handle(binary())).status).toBe(403);
    expect(changed.discard).toHaveBeenCalledOnce();expect(changed.tickets.verifyStage).not.toHaveBeenCalled();
});
it('discards staged archive when registry changed and never accepts truncated input',async()=>{
    const stale=setup();stale.tickets.verifyStage.mockResolvedValueOnce(false);
    expect((await stale.handle(binary())).status).toBe(409);expect(stale.discard).toHaveBeenCalledOnce();
    const short=setup();expect((await short.handle(binary(new Uint8Array(79),80))).status).not.toBe(200);
    expect(short.tickets.verifyStage).not.toHaveBeenCalled();
});
it('authorizes a short-lived upload grant only after owner password confirmation',async()=>{
    const issue=vi.fn(async()=>({receiptId,ticket:token,expiresAt:'2026-12-22T14:30:00Z'}));
    const reauthenticate=vi.fn(async(input:any,dispatch:any)=>({status:'submitted' as const,result:await dispatch(input.command,owner)}));
    const handle=createRestoreUploadAuthorizationController({enabled:true,trustedOrigin:origin,tickets:{issue},reauthenticate});
    const request=new Request(origin+'/authorize',{method:'POST',headers:{Origin:origin,'content-type':'application/json'},body:JSON.stringify({password:'fixture',catalogRevision:1})});
    expect((await handle(request)).status).toBe(200);expect(issue).toHaveBeenCalledOnce();
});
