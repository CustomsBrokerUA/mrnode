// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createRestorePrepareController} from './restore-prepare-controller';

const origin='https://app.fixture.invalid',receiptId=randomUUID(),owner={id:'fixture',email:'owner@example.invalid',sessionVersion:1};
const req=()=>new Request(origin+'/prepare',{method:'POST',headers:{Origin:origin,'content-type':'application/json'},body:JSON.stringify({receiptId,catalogRevision:4,password:'fictional'})});
function setup(){
    const reserve=vi.fn(async()=>({receiptId,restoreId:randomUUID(),catalogRevision:4,sourceEntryId:'source',targetEntryId:'target',installationId:randomUUID(),
        ciphertextSha256:'a'.repeat(64),targetDatabase:'fixture',targetRole:'fixture'}));
    const requestPlan=vi.fn(async()=>({receiptId,targetUrl:'synthetic-plan-credential'} as never));
    const reauthenticate=vi.fn(async(input:any,dispatch:any)=>({status:'submitted' as const,result:await dispatch(input.command,owner)}));
    const currentOwner=vi.fn(async()=>owner);
    return {handle:createRestorePrepareController({enabled:true,trustedOrigin:origin,registry:{reserve},reauthenticate,requestPlan,currentOwner}),reserve,requestPlan,currentOwner};
}
it('reserves only after explicit password action then returns a private attachment without changing active connection',async()=>{
    const f=setup(),res=await f.handle(req());
    expect(res.status).toBe(200);expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="mrnode-restore-plan.json"');
    expect(f.reserve).toHaveBeenCalledWith({owner,receiptId,catalogRevision:4,authorizedRestore:true});expect(f.requestPlan).toHaveBeenCalledOnce();
});
it('returns no temporary credentials when reservation rejected or owner changed after issuance',async()=>{
    const a=setup();a.reserve.mockResolvedValueOnce(null as never);
    expect((await a.handle(req())).status).toBe(503);expect(a.requestPlan).not.toHaveBeenCalled();
    const b=setup();b.currentOwner.mockResolvedValueOnce({...owner,sessionVersion:2});
    const res=await b.handle(req());expect(res.status).toBe(503);expect(res.headers.has('content-disposition')).toBe(false);
});
