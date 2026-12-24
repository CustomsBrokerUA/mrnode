// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {bindOrdinaryRestoreObservation,type RestoreCandidatePhysicalProof} from './restore-candidate-observer';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';
import type {AccessSnapshot} from './recovery-access';
const now=Date.now(),restoreId=randomUUID(),suffix=restoreId.replace(/-/g,'').slice(0,16);
const sourceResource='neon:synthetic-source:br-source:ep-source:42',targetResource='neon:synthetic-target:br-target:ep-target:43';
const reservation={installationId:randomUUID(),restoreId,receiptId:randomUUID(),catalogRevision:1,sourceEntryId:'source',
    targetEntryId:'restore-'+restoreId, targetDatabase:'mrnode_restore_'+suffix,targetRole:'mrnode_restore_role_'+suffix,ciphertextSha256:'a'.repeat(64)};
const target={resource:targetResource,database:reservation.targetDatabase,role:reservation.targetRole};
const p:RestoreCandidatePhysicalProof={...reservation,sourceResource,targetResource,sourceDatabase:"source_db",sourceObserverRole:"source_reader",targetObserverRole:"target_reader",sourceSystemIdentifier:'1111111111111111111',
    targetSystemIdentifier:'2222222222222222222',checkedAtMs:now-1000,providerIdentityVerified:true,restoreReceiptVerified:true,
    integrityVerified:true,schemaCompatible:true,restoreRoleClosed:true,runtimeLoginClosed:true,backgroundSyncDisabled:true,
    sourceObservationReadOnly:true,targetObservationReadOnly:true};
const snapshot:AccessSnapshot={accounts:[{subject:'fictional-owner',enabled:true,sessionVersion:4,credentialEpoch:100,administrator:true}],
    grants:[{subject:'fictional-owner',company:'fictional-company',role:'OWNER'}]};
const evidence={snapshot,artifactDigest:'b'.repeat(64),migrationDigest:'c'.repeat(64),quiescent:true};
const authority={snapshot,epoch:7,complete:true,coverageVersion:RECOVERY_COVERAGE_VERSION,coverageMask:ALL_RECOVERY_COVERAGE};
const input={reservation,target,sourceResource,before:p,after:{...p,checkedAtMs:now},sourceAccess:evidence,candidateAccess:evidence,authority,nowMs:now};
it('accepts exact independent proof and current complete identity evidence; no activation',()=>{
    const accepted=bindOrdinaryRestoreObservation(input);
    expect(accepted).toMatchObject({restoreId,targetResource,targetDatabase:target.database,authorizationEpoch:7,candidateSnapshot:snapshot});
});
it('rejects credential drift even when declarations and schema are unchanged',()=>{
    const changed={...snapshot,accounts:[{...snapshot.accounts[0],credentialEpoch:101}]};
    expect(bindOrdinaryRestoreObservation({...input,candidateAccess:{...evidence,snapshot:changed}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,candidateAccess:{...evidence,artifactDigest:'e'.repeat(64)}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,authority:{...authority,snapshot:changed}})).toBeNull();
});
it('rejects missing coverage, active sessions/work, stale or physically substituted evidence',()=>{
    expect(bindOrdinaryRestoreObservation({...input,authority:{...authority,coverageMask:1}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,candidateAccess:{...evidence,quiescent:false}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,before:{...p,checkedAtMs:now-120000}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,after:{...input.after,targetSystemIdentifier:p.sourceSystemIdentifier}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,after:{...input.after,targetResource:'wrong-target'}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,after:{...input.after,ciphertextSha256:'d'.repeat(64)}})).toBeNull();
    expect(bindOrdinaryRestoreObservation({...input,after:{...input.after,runtimeLoginClosed:false} as unknown as RestoreCandidatePhysicalProof})).toBeNull();
});
