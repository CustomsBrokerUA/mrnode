import 'server-only';
import {executeSwitchStep} from './switch-operator';
import type {PostgresControlRegistry} from './control-registry';
import {isRollbackPhase} from './rollback-approval';
type StepInput=Parameters<typeof executeSwitchStep>[0];
type Inspection=NonNullable<Awaited<ReturnType<PostgresControlRegistry['inspectSwitchStep']>>>;
/** One iteration of the independent worker. No effect before durable claim.
 * Pending provider deployments do not consume a verify claim. Lost/unknown
 * effects surface as reconciliation, never silently retried; rollback requires
 * separate authorization. Only a verified hosted adapter can supply receipts. */
export async function runIndependentSwitchTick(input:{
    registry:StepInput['registry']&Pick<PostgresControlRegistry,'inspectSwitchStep'|'verifyTargetAuthorizationAtOpen'|'verifyOriginalAuthorizationAtOpen'|'verifyOrdinaryRollbackApproval'>;
    rollbackAuthorized:boolean;
    checkBeforeClaim(step:Readonly<Inspection>):Promise<'ready'|'pending'|'reconcile'>;
    verifyBeforeOpen:StepInput['verifyBeforeOpen'];
    perform:StepInput['perform'];
}):Promise<{status:'idle'|'pending'|'reconcile'|'not-claimed'|'rollback-approval-required'|'advanced';phase?:string}>{
    try{
        const step=await input.registry.inspectSwitchStep();
        if(!step)return {status:'idle'};
        if(step.claimed)return {status:'reconcile',phase:step.state.phase};
        if(step.state.phase==='needs-recovery')return {status:'reconcile',phase:step.state.phase};
        if(isRollbackPhase(step.state.phase)&&(!input.rollbackAuthorized||!await input.registry.verifyOrdinaryRollbackApproval(step.operationId,step.state.revision)))return {status:'rollback-approval-required',phase:step.state.phase};
        const check=await input.checkBeforeClaim(step);
        if(check!=='ready')return {status:check,phase:step.state.phase};
        if(step.state.phase==='open-target'&&!await input.registry.verifyTargetAuthorizationAtOpen(step.operationId,step.state.revision))return {status:'reconcile',phase:step.state.phase};
        if(step.state.phase==='open-original'&&!await input.registry.verifyOriginalAuthorizationAtOpen(step.operationId,step.state.revision))return {status:'reconcile',phase:step.state.phase};
        if(step.state.expectedWorkerCount===0&&['open-target','open-original'].includes(step.state.phase))return {status:'pending',phase:step.state.phase};
        const result=await executeSwitchStep({registry:input.registry,operationId:step.operationId,revision:step.state.revision,rollbackAuthorized:input.rollbackAuthorized,
            verifyBeforeOpen:async claim=>{
                if(claim.state.phase==='open-target'&&!await input.registry.verifyTargetAuthorizationAtOpen(claim.operationId,claim.state.revision))return null;
                if(claim.state.phase==='open-original'&&!await input.registry.verifyOriginalAuthorizationAtOpen(claim.operationId,claim.state.revision))return null;
                return input.verifyBeforeOpen(claim);
            },
            perform:input.perform});
        return result.status==='advanced'?{status:'advanced',phase:result.state.phase}:{status:result.status,phase:step.state.phase};
    }catch{return {status:'reconcile'};}
}
