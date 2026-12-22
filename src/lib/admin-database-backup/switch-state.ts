/**
 * Pure state machine for an audited switch job. A trusted deployment adapter
 * submits observations under a durable exclusive lease and compare-and-swap;
 * the browser is never allowed to submit these events itself.
 */
type Phase = 'freeze' | 'activate-target' | 'verify-target' | 'open-target' | 'rollback' | 'verify-original' | 'open-original' | 'done' | 'rolled-back' | 'needs-recovery';
export type SwitchState = { phase: Phase; originalId: string; targetId: string; revision: number; activeId: string; expectedWorkerCount: 0 | 1; emergencyReleaseId?:string };
export type DeploymentObservation = {
    revision: number;
    type: 'writes-frozen' | 'deployment-started' | 'healthy' | 'writes-enabled' | 'failure';
    observedDatabaseId?: string;
    workerCount?: number;
};

export function advanceSwitch(s: SwitchState, event: DeploymentObservation): SwitchState | null {
    if (event.revision !== s.revision || s.originalId === s.targetId || !Number.isSafeInteger(s.revision)
        || (s.emergencyReleaseId && (s.expectedWorkerCount!==0||['rollback','verify-original','open-original','rolled-back'].includes(s.phase)))
        || (s.expectedWorkerCount !== 0 && s.expectedWorkerCount !== 1) || s.revision < 0 || s.revision >= Number.MAX_SAFE_INTEGER) return null;
    const move = (phase: Phase, activeId = s.activeId): SwitchState => ({ ...s, phase, activeId, revision: s.revision + 1 });
    if (s.phase === 'freeze' && event.type === 'writes-frozen'
        && event.observedDatabaseId === s.originalId && event.workerCount === 0) return move('activate-target');
    if (s.phase === 'activate-target' && event.type === 'deployment-started') return move('verify-target');
    if (s.phase === 'verify-target' && event.type === 'healthy'
        && event.observedDatabaseId === s.targetId && event.workerCount === 0) return move('open-target', s.targetId);
    if (s.phase === 'open-target' && event.type === 'writes-enabled'
        && event.observedDatabaseId === s.targetId && event.workerCount === s.expectedWorkerCount) return move('done');
    if(s.emergencyReleaseId&&event.type==='failure')return move('needs-recovery');
    if ((s.phase === 'activate-target' || s.phase === 'verify-target') && event.type === 'failure') return move('rollback');
    // Once writes might have reached a different DB, automatic rollback can lose those writes.
    if (s.phase === 'open-target' && event.type === 'failure') return move('needs-recovery');
    if (s.phase === 'freeze' && event.type === 'failure') return move('needs-recovery');
    if (s.phase === 'rollback' && event.type === 'deployment-started') return move('verify-original');
    if (s.phase === 'verify-original' && event.type === 'healthy'
        && event.observedDatabaseId === s.originalId && event.workerCount === 0) return move('open-original', s.originalId);
    if (s.phase === 'open-original' && event.type === 'writes-enabled'
        && event.observedDatabaseId === s.originalId && event.workerCount === s.expectedWorkerCount) return move('rolled-back');
    if (['rollback', 'verify-original', 'open-original'].includes(s.phase) && event.type === 'failure') return move('needs-recovery');
    return null;
}
