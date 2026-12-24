// @vitest-environment node
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createRestorePlanClient,createRestorePlanOperatorHandler} from './restore-plan-transport';
import {publicKeyFingerprint,signOfflineRestorePlan} from './offline-restore-plan.mjs';
import type {RestoreReservation} from './restore-request';

const installationId=randomUUID(),restoreId=randomUUID(),suffix=restoreId.replace(/-/g,'').slice(0,16);
const reservation:RestoreReservation={installationId,restoreId,receiptId:randomUUID(),catalogRevision:5,sourceEntryId:'source',
    targetEntryId:'restore-'+restoreId,ciphertextSha256:'a'.repeat(64),targetDatabase:'mrnode_restore_'+suffix,targetRole:'mrnode_restore_role_'+suffix};
const token='fictional-only-restore-plan-token-01234567',origin='https://operator.fixture.invalid';
it('validates the exact signed temporary plan across private scoped transport; rejects tampered or wrong association',async()=>{
    const operator=generateKeyPairSync('ed25519'),archive=generateKeyPairSync('ed25519');
    const issue=vi.fn(async(r:RestoreReservation)=>{
        const now=Date.now();
        return signOfflineRestorePlan({installationId:r.installationId,receiptId:r.receiptId,catalogRevision:r.catalogRevision,restoreId:r.restoreId,
            ciphertextSha256:r.ciphertextSha256,archiveSignerSha256:publicKeyFingerprint(archive.publicKey),sourceResource:'source',sourceHost:'source.invalid',
            targetResource:'separate',targetUrl:`postgresql://${r.targetRole}:fixture@target.invalid/${r.targetDatabase}?sslmode=verify-full`,
            caSha256:'b'.repeat(64),issuedAt:now,expiresAt:now+60000},operator.privateKey);
    });
    const handle=createRestorePlanOperatorHandler({installationId,callerToken:token,issue});
    const config={installationId,operatorOrigin:origin,callerToken:token,trustedOperator:operator.publicKey,trustedArchiveSigner:archive.publicKey};
    const client=createRestorePlanClient({...config,fetchImpl:(url,init)=>handle(new Request(url,init))});
    const plan=await client(reservation,new AbortController().signal);
    expect(plan?.restoreId).toBe(restoreId);expect(issue).toHaveBeenCalledOnce();
    const tamper=createRestorePlanClient({...config,fetchImpl:async()=>Response.json({...plan,targetUrl:'postgresql://fake@wrong.invalid/other'})});
    expect(await tamper(reservation,new AbortController().signal)).toBeNull();
    expect(await client({...reservation,targetDatabase:'existing'},new AbortController().signal)).toBeNull();
    expect(issue).toHaveBeenCalledOnce();
});
