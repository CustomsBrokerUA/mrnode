// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {collectRecoveryAccessEvidence,compareObservedRecoveryEvidence} from './recovery-access-observer';
const key=Buffer.alloc(32,7);
const fixture=()=>{
    const account={id:'owner',email:'fixture@example.invalid',passwordHash:'fictional-password-hash',sessionVersion:1,role:'ADMIN',companyId:null,activeCompanyId:null};
    const company={id:'company',edrpou:'00000001',isActive:true,deletedAt:null,customsToken:'fictional-ciphertext',syncSettings:null};
    const mk=(rows:unknown[])=>({findMany:vi.fn(async()=>rows)});
    const tx={user:mk([account]),company:mk([company]),userCompany:mk([{userId:'owner',companyId:'company',role:'OWNER',isActive:true}]),
        googleIdentity:mk([{userId:'owner',subject:'fictional-google-subject',canRecoverByEmail:false}]),passwordReset:mk([]),companyInvitation:mk([]),
        registrationChallenge:mk([]),registrationMailBudget:mk([]),$queryRaw:vi.fn(async()=>[{migration_name:'fixture',checksum:'fake',finished:true,rolled_back:false}]),
        syncJob:{count:vi.fn(async()=>0)},declarationRestoreJob:{count:vi.fn(async()=>0)},operationLock:{count:vi.fn(async()=>0)}};
    const db={$transaction:async(fn:any)=>fn(tx)} as never;
    return {db,tx,account,company};
};
it('returns only HMACs and access summary; exact credentials, grants, pending artifacts and schema must match',async()=>{
    const a=fixture(),b=fixture();
    const source=await collectRecoveryAccessEvidence(a.db,key);
    expect(source).not.toBeNull();
    expect(JSON.stringify(source)).not.toContain('fixture@example.invalid');
    expect(JSON.stringify(source)).not.toContain('fictional-password-hash');
    expect(JSON.stringify(source)).not.toContain('fictional-ciphertext');
    expect(JSON.stringify(source)).not.toContain('fictional-google-subject');
    expect(compareObservedRecoveryEvidence(source,await collectRecoveryAccessEvidence(b.db,key))).toBe(true);
    b.account.passwordHash='new-fictional';expect(compareObservedRecoveryEvidence(source,await collectRecoveryAccessEvidence(b.db,key))).toBe(false);
    b.account.passwordHash=a.account.passwordHash;
    b.tx.declarationRestoreJob.count.mockResolvedValueOnce(1);expect(compareObservedRecoveryEvidence(source,await collectRecoveryAccessEvidence(b.db,key))).toBe(false);
    b.tx.googleIdentity.findMany.mockResolvedValueOnce([{userId:'owner',subject:'different',canRecoverByEmail:false}]);
    expect(compareObservedRecoveryEvidence(source,await collectRecoveryAccessEvidence(b.db,key))).toBe(false);
    expect(compareObservedRecoveryEvidence(source,await collectRecoveryAccessEvidence(b.db,Buffer.alloc(32,8)))).toBe(false);
    expect(await collectRecoveryAccessEvidence(a.db,Buffer.alloc(1))).toBeNull();
});
