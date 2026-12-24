import {randomBytes} from 'node:crypto';
const marker=Symbol.for('mrnode.recovery.actual-worker-state.v1');
type WorkerState=Readonly<{processNonce:string;workersSuppressed:boolean}>;
const host=globalThis as unknown as Record<symbol,WorkerState|undefined>;
/** Only instrumentation calls this before workers start. Once a process may
 * have started workers it can never attest suppression. */
export function noteRecoveryWorkerState(suppressed:boolean):void {
    const prior=host[marker];
    if(prior?.workersSuppressed===false)return;
    host[marker]=Object.freeze({processNonce:prior?.processNonce??randomBytes(32).toString('hex'),workersSuppressed:suppressed===true});
}
export function observedRecoveryWorkerState():WorkerState|null{
    const state=host[marker];
    return state?.workersSuppressed===true&&/^[a-f0-9]{64}$/.test(state.processNonce)?state:null;
}
