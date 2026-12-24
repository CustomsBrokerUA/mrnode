import 'server-only';
import type { PostgresControlRegistry } from './control-registry';
import type { DeploymentObservation, SwitchState } from './switch-state';

type Claim = {
    operationId: string;
    claimId: string;
    state: SwitchState;
    previousDeploymentId: string | null;
};
export type SwitchStepReceipt = {
    operationId: string; claimId: string; revision: number; phase: SwitchState['phase'];
    // Trusted adapter observes provider/process/roles independently. No request
    // body or application health response alone can create these receipts.
    outcome: 'frozen' | 'deployed' | 'verified' | 'opened' | 'definitive-failure';
    observedDatabaseId: string;
    deploymentId: string | null;
    originalWritesClosed: boolean;
    targetWritesClosed: boolean;
    workerCount: number;
};
type StepResult = { status: 'advanced'; state: SwitchState } |
    { status: 'not-claimed' | 'reconcile' | 'rollback-approval-required' };

function observation(claim: Claim, receipt: SwitchStepReceipt): { event: DeploymentObservation; deploymentId: string | null } | null {
    const {state,previousDeploymentId} = claim;
    if (!receipt || receipt.operationId !== claim.operationId || receipt.claimId !== claim.claimId ||
        receipt.revision !== state.revision || receipt.phase !== state.phase ||
        (receipt.workerCount !== 0 && receipt.workerCount !== 1) ||
        typeof receipt.originalWritesClosed !== 'boolean' || typeof receipt.targetWritesClosed !== 'boolean' ||
        (receipt.deploymentId !== null && (typeof receipt.deploymentId !== 'string' ||
            !receipt.deploymentId.length || receipt.deploymentId.length > 200))) return null;
    const expected = ['rollback','verify-original','open-original','freeze'].includes(state.phase)
        ? state.originalId : state.targetId;
    const bothFenced = receipt.originalWritesClosed && receipt.targetWritesClosed && receipt.workerCount === 0;
    const event = (type: DeploymentObservation['type']) => ({
        revision: state.revision, type, observedDatabaseId: receipt.observedDatabaseId, workerCount: receipt.workerCount,
    });
    if (receipt.outcome === 'definitive-failure') {
        // Before possible writes, rollback requires positive evidence BOTH
        // databases remain fenced; unknown results require reconciliation.
        // After opening, the state machine always requires recovery.
        if (receipt.observedDatabaseId !== expected) return null;
        if (!['open-target','open-original'].includes(state.phase) && !bothFenced) return null;
        if (['verify-target','verify-original','open-target','open-original'].includes(state.phase)
            && (!previousDeploymentId || previousDeploymentId !== receipt.deploymentId)) return null;
        return {event:event('failure'),deploymentId:receipt.deploymentId};
    }
    if (receipt.observedDatabaseId !== expected) return null;
    switch (state.phase) {
        case 'freeze':
            return receipt.outcome === 'frozen' && bothFenced && receipt.deploymentId === null
                ? {event:event('writes-frozen'),deploymentId:null} : null;
        case 'activate-target':
        case 'rollback':
            return receipt.outcome === 'deployed' && bothFenced && receipt.deploymentId
                ? {event:event('deployment-started'),deploymentId:receipt.deploymentId} : null;
        case 'verify-target':
        case 'verify-original':
            return receipt.outcome === 'verified' && bothFenced && previousDeploymentId && receipt.deploymentId === previousDeploymentId
                ? {event:event('healthy'),deploymentId:previousDeploymentId} : null;
        case 'open-target':
        case 'open-original':
            return receipt.outcome === 'opened' && previousDeploymentId && receipt.deploymentId === previousDeploymentId &&
                receipt.workerCount === state.expectedWorkerCount &&
                (state.phase === 'open-target' ? receipt.originalWritesClosed && !receipt.targetWritesClosed
                    : !receipt.originalWritesClosed && receipt.targetWritesClosed)
                ? {event:event('writes-enabled'),deploymentId:previousDeploymentId} : null;
        default: return null;
    }
}

/** Independent trusted operator only. A claim is committed BEFORE calling the
 * provider. There is no automatic claim retry or expiry: after a network
 * failure the provider action could already have happened. A separate,
 * explicitly approved reconciliation workflow must examine reality. */
export async function executeSwitchStep(input: {
    registry: Pick<PostgresControlRegistry,'read'|'claimSwitchStep'|'completeClaimedSwitchStep'>;
    operationId: string; revision: number;
    rollbackAuthorized: boolean;
    /** Independently re-observe identity and both fences immediately before opening.
     * The real provider must additionally prevent concurrent changes between
     * this observation and opening; no hosted adapter is implemented here. */
    verifyBeforeOpen(claim: Readonly<Claim>): Promise<SwitchStepReceipt | null>;
    perform(claim: Readonly<Claim>): Promise<SwitchStepReceipt | null>;
}): Promise<StepResult> {
    try {
        const current = await input.registry.read();
        if (!current?.operation || current.operation.id !== input.operationId ||
            current.revision !== input.revision) return {status:'not-claimed'};
        // Rollback is a separate authorized operator action, never automatic.
        if (['rollback','verify-original','open-original'].includes(current.operation.state.phase)
            && input.rollbackAuthorized !== true) return {status:'rollback-approval-required'};
        const reserved = await input.registry.claimSwitchStep(input.operationId,input.revision);
        if (!reserved) return {status:'not-claimed'};
        const claim: Claim = Object.freeze({
            operationId:input.operationId, claimId:reserved.claimId,
            state:Object.freeze({...reserved.state}), previousDeploymentId:reserved.previousDeploymentId,
        });
        if (claim.state.phase === 'open-target' || claim.state.phase === 'open-original') {
            const preflight = await input.verifyBeforeOpen(claim);
            const expected = claim.state.phase === 'open-target' ? claim.state.targetId : claim.state.originalId;
            if (!preflight || preflight.operationId !== claim.operationId || preflight.claimId !== claim.claimId ||
                preflight.revision !== claim.state.revision || preflight.phase !== claim.state.phase ||
                preflight.outcome !== 'verified' || preflight.observedDatabaseId !== expected ||
                !claim.previousDeploymentId || preflight.deploymentId !== claim.previousDeploymentId ||
                preflight.originalWritesClosed !== true || preflight.targetWritesClosed !== true ||
                preflight.workerCount !== 0) return {status:'reconcile'};
        }
        const receipt = await input.perform(claim);
        const proof = receipt && observation(claim,receipt);
        if (!proof) return {status:'reconcile'};
        const state = await input.registry.completeClaimedSwitchStep(input.operationId,claim.claimId,proof.event,proof.deploymentId);
        return state ? {status:'advanced',state} : {status:'reconcile'};
    } catch { return {status:'reconcile'}; }
}
