import 'server-only';
import { createPrivateKey, sign } from 'node:crypto';
import type { PostgresControlRegistry } from './control-registry';
import type { executeSwitchStep } from './switch-operator';
import { matchesExpectedRuntimeUrl, recoveryLaunchPermitBytes, type RecoveryLaunchChallenge, type RecoveryLaunchPermit } from './runtime-launch-gate';

type Claim = Parameters<Parameters<typeof executeSwitchStep>[0]['perform']>[0];
type Observation = {
    deploymentId: string;
    databaseId: string;
    exclusiveDirectBinding: boolean;
    accessVerified: boolean;
    oldRuntimeClosed: boolean;
    targetRuntimeClosed: boolean;
    workerCount: number;
};

/** Only the independent operator in its currently claimed OPEN step. The
 * trusted adapters must verify provider/physical/resource identity, hold
 * exclusive change authority (including app replicas and migration logins),
 * and never expose this to the runtime/browser. Postgres role opening uses a
 * separately provisioned narrow operator. No production adapter is supplied.
 * Once the database could have opened, any unknown result requires manual
 * reconciliation rather than another grant or automatic rollback. */
export async function issueRuntimeLaunchPermit(input: {
    registry: Pick<PostgresControlRegistry,'reserveRuntimeLaunch'>;
    claim: Claim;
    installationId: string;
    challenge: RecoveryLaunchChallenge;
    expectedRuntimeUrl: string;
    operatorPrivateKey: string;
    signal?:AbortSignal;
    /** Read-only trusted attestation; cannot rely merely on runtime challenge. */
    observe(): Promise<Observation | null>;
    openExactRuntimeRole(): Promise<void>;
}): Promise<RecoveryLaunchPermit | null> {
    try {
        const canceled=()=>input.signal?.aborted===true;
        if(canceled())return null;
        const c = Object.freeze({...input.challenge});
        const { claim } = input;
        const { state } = claim;
        if (state.phase !== 'open-target' && state.phase !== 'open-original') return null;
        const expected = state.phase === 'open-target' ? state.targetId : state.originalId;
        if (!claim.previousDeploymentId || state.activeId !== expected || c.databaseId !== expected ||
            c.installationId !== input.installationId || c.operationId !== claim.operationId || c.revision !== state.revision ||
            c.deploymentId !== claim.previousDeploymentId || !matchesExpectedRuntimeUrl(c,input.expectedRuntimeUrl)) return null;
        const key = createPrivateKey(input.operatorPrivateKey);
        if (key.asymmetricKeyType !== 'ed25519') return null;
        const observed = (o:Observation|null, targetClosed:boolean) => o?.deploymentId === c.deploymentId &&
            o.databaseId === expected && o.exclusiveDirectBinding === true && o.accessVerified === true &&
            o.oldRuntimeClosed === true && o.targetRuntimeClosed === targetClosed && o.workerCount === 0;
        if (!observed(await input.observe(),true)||canceled()) return null;
        // Commit the one-process reservation BEFORE any role opening. No
        // retry even if the process disconnects or the response is lost.
        if (canceled()||!await input.registry.reserveRuntimeLaunch(claim.claimId,c)||canceled()) return null;
        if (!observed(await input.observe(),true)||canceled()) return null;
        await input.openExactRuntimeRole();
        if (canceled()||!observed(await input.observe(),false)||canceled()) return null;
        const expiresAt = Date.now()+15_000;
        return { expiresAt,signature:sign(null,recoveryLaunchPermitBytes(c,expiresAt),key).toString('base64') };
    } catch { return null; }
}
