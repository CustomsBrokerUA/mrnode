// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createEmergencyReapprovalWorkflow} from './emergency-reapproval-workflow';
import type {EmergencyReapprovalDecision} from './emergency-reapproval-policy';
const now=Date.now(),d:EmergencyReapprovalDecision={installationId:randomUUID(),restoreId:randomUUID(),receiptId:randomUUID(),claimId:randomUUID(),
    decisionId:randomUUID(),catalogRevision:2,keyGeneration:1,quarantineDigest:'a'.repeat(64),evidenceDigest:'b'.repeat(64),accountId:'fixture',
    kind:'account',emailCommitment:'c'.repeat(64),credentialCommitment:'d'.repeat(64),requestedAt:now-10,expiresAt:now+110000};
it('does not claim or apply on absent independent evidence or abort',async()=>{
    const registry={claim:vi.fn(async()=>null),markVerified:vi.fn(async()=>false)},apply=vi.fn(async()=>null),verify=vi.fn(async()=>null);
    const run=createEmergencyReapprovalWorkflow({registry,apply,verifyCurrentEvidence:verify});
    const signal=new AbortController();signal.abort();
    expect(await run(d,'not-a-signature',undefined,signal.signal)).toBeNull();
    expect(verify).not.toHaveBeenCalled();
    expect(await run(d,'not-a-signature',undefined,new AbortController().signal)).toBeNull();
    expect(registry.claim).not.toHaveBeenCalled();expect(apply).not.toHaveBeenCalled();
});
