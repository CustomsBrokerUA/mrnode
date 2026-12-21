// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { executePermanentPromotion } from './permanent-promotion-command';
const owner = {id:'owner',email:'owner@example.invalid',sessionVersion:2};
const command = {kind:'make-active-permanent',activeDatabaseId:'new',activeRevision:4,retiredDatabaseId:'old',retiredRevision:4,catalogRevision:4,confirmation:'old'};
function fake() {
    const currentOwner = vi.fn<()=>Promise<typeof owner|null>>().mockResolvedValue(owner);
    const proof={databaseId:'new',databaseRevision:4,checkedAtMs:Date.now(),outsideDatabaseInstance:true,separateRestoreVerified:true,activeConnectionHealthy:true};
    const makeActivePermanent = vi.fn().mockResolvedValue({decision:'needs-recovery-point'});
    const findVerifiedRecovery = vi.fn().mockResolvedValue(proof);
    const gate={currentOwner,claimAttempt:async()=>true,credentialFor:async()=>({sessionVersion:2,passwordHash:'stub'}),
        comparePassword:async (password:string)=>password==='synthetic'};
    return {currentOwner,proof,makeActivePermanent,findVerifiedRecovery,gate,registry:{makeActivePermanent}};
}
it('only server evidence and authenticated owner reach the registry',async()=>{
    const x=fake();
    expect((await executePermanentPromotion({command:{...command,recovery:x.proof},password:'synthetic'},x)).status).toBe('invalid-request');
    expect(x.findVerifiedRecovery).not.toHaveBeenCalled();
    expect((await executePermanentPromotion({command,password:'wrong'},x)).status).toBe('verification-failed');
    expect(x.makeActivePermanent).not.toHaveBeenCalled();
    await executePermanentPromotion({command,password:'synthetic'},x);
    expect(x.makeActivePermanent).toHaveBeenCalledOnce();
    expect(x.makeActivePermanent.mock.calls[0][0]).toMatchObject({actorAccountId:'owner',recovery:x.proof});
});
it('refuses the action after access is revoked during recovery verification',async()=>{
    const x=fake();
    x.findVerifiedRecovery.mockImplementationOnce(async()=>{
        x.currentOwner.mockResolvedValue(null);
        return x.proof;
    });
    expect(await executePermanentPromotion({command,password:'synthetic'},x)).toEqual({status:'submitted',result:{decision:'unavailable'}});
    expect(x.makeActivePermanent).not.toHaveBeenCalled();
});
