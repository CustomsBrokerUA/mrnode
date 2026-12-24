// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {runIndependentSwitchTick} from './switch-worker';
import type {SwitchState} from './switch-state';
const state:SwitchState={phase:'verify-target',originalId:'source',targetId:'target',activeId:'source',revision:3,expectedWorkerCount:0};
function fixture(){
    const operationId='fixture',claimId='11111111-1111-4111-8111-111111111111' as const,previousDeploymentId='deploy';
    const inspectSwitchStep=vi.fn(async()=>({operationId,state,claimed:false,previousDeploymentId}));
    const read=vi.fn(async()=>({revision:3,operation:{id:operationId,state},catalog:{revision:0,activeDatabaseId:'source',entries:[]}}));
    const claimSwitchStep=vi.fn(async()=>({claimId,state,previousDeploymentId}));
    const completeClaimedSwitchStep=vi.fn(async()=>({...state,phase:'open-target' as const,revision:4,activeId:'target'}));
    const verifyTargetAuthorizationAtOpen=vi.fn(async()=>true),verifyOriginalAuthorizationAtOpen=vi.fn(async()=>true),verifyOrdinaryRollbackApproval=vi.fn(async()=>true);
    const checkBeforeClaim=vi.fn(async()=> 'ready' as const);
    const verifyBeforeOpen=vi.fn(async()=>null);
    const perform=vi.fn(async()=>({operationId,claimId,revision:3,phase:state.phase,outcome:'verified' as const,observedDatabaseId:'target',deploymentId:previousDeploymentId,
        originalWritesClosed:true,targetWritesClosed:true,workerCount:0}));
    const registry={read,claimSwitchStep,completeClaimedSwitchStep,inspectSwitchStep,verifyTargetAuthorizationAtOpen,verifyOriginalAuthorizationAtOpen,verifyOrdinaryRollbackApproval};
    return {registry,checkBeforeClaim,verifyBeforeOpen,perform,rollbackAuthorized:false};
}
it('waits for the provider without taking the irreversible verify claim; uncertain claims never retry',async()=>{
    const f=fixture();f.checkBeforeClaim.mockResolvedValueOnce('pending' as never);
    expect((await runIndependentSwitchTick(f)).status).toBe('pending');expect(f.registry.claimSwitchStep).not.toHaveBeenCalled();
    f.registry.inspectSwitchStep.mockResolvedValueOnce({operationId:'fixture',state,claimed:true,previousDeploymentId:'deploy'});
    expect((await runIndependentSwitchTick(f)).status).toBe('reconcile');expect(f.registry.claimSwitchStep).not.toHaveBeenCalled();
    expect((await runIndependentSwitchTick(f)).status).toBe('advanced');expect(f.registry.completeClaimedSwitchStep).toHaveBeenCalledOnce();
});
it('requires fresh authorization before target opening and separate approval for rollback',async()=>{
    const f=fixture();
    f.registry.inspectSwitchStep.mockResolvedValueOnce({operationId:'fixture',state:{...state,phase:'open-target',activeId:'target'},claimed:false,previousDeploymentId:'deploy'});
    f.registry.verifyTargetAuthorizationAtOpen.mockResolvedValueOnce(false);
    expect((await runIndependentSwitchTick(f)).status).toBe('reconcile');expect(f.registry.claimSwitchStep).not.toHaveBeenCalled();
    f.registry.inspectSwitchStep.mockResolvedValueOnce({operationId:'fixture',state:{...state,phase:'rollback'},claimed:false,previousDeploymentId:'deploy'});
    expect((await runIndependentSwitchTick(f)).status).toBe('rollback-approval-required');expect(f.registry.claimSwitchStep).not.toHaveBeenCalled();
});

it('denies original opening without a durable approval and fresh current authority',async()=>{
    const f=fixture();f.rollbackAuthorized=true;
    const rollbackState={...state,phase:'open-original' as const,activeId:'source'};
    f.registry.inspectSwitchStep.mockResolvedValueOnce({operationId:'fixture',state:rollbackState,claimed:false,previousDeploymentId:'old-deploy'});
    f.registry.verifyOrdinaryRollbackApproval.mockResolvedValueOnce(false);
    expect((await runIndependentSwitchTick(f)).status).toBe('rollback-approval-required');
    f.registry.inspectSwitchStep.mockResolvedValueOnce({operationId:'fixture',state:rollbackState,claimed:false,previousDeploymentId:'old-deploy'});
    f.registry.verifyOriginalAuthorizationAtOpen.mockResolvedValueOnce(false);
    expect((await runIndependentSwitchTick(f)).status).toBe('reconcile');
    expect(f.registry.claimSwitchStep).not.toHaveBeenCalled();
});

it('leaves guarded OPEN to waiting runtime coordinator without a generic claim',async()=>{
    const f=fixture();
    f.registry.inspectSwitchStep.mockResolvedValueOnce({operationId:'fixture',state:{...state,phase:'open-target',activeId:'target'},claimed:false,previousDeploymentId:'deploy'});
    expect((await runIndependentSwitchTick(f)).status).toBe('pending');
    expect(f.registry.claimSwitchStep).not.toHaveBeenCalled();expect(f.perform).not.toHaveBeenCalled();
});
