import 'server-only';
import { withBackupReauthentication } from './protected-command';
import type { PermanentPromotionIntent, IndependentRecoveryProof } from './catalog-policy';
import type { PostgresControlRegistry } from './control-registry';

type Gate = Parameters<typeof withBackupReauthentication>[1];
type Result = Awaited<ReturnType<PostgresControlRegistry['makeActivePermanent']>>;

/** Connect only to independently verified server recovery evidence, not to an HTTP payload. */
export function executePermanentPromotion(raw: unknown, deps: {
    gate: Gate;
    registry: Pick<PostgresControlRegistry,'makeActivePermanent'>;
    findVerifiedRecovery(intent: PermanentPromotionIntent): Promise<IndependentRecoveryProof | null>;
}) {
    return withBackupReauthentication<Result>(raw, deps.gate, async (command, owner) => {
        if (command.kind !== 'make-active-permanent') return {decision:'unavailable'};
        const {kind: _kind, ...intent} = command;
        const proof = await deps.findVerifiedRecovery(intent);
        const still = await deps.gate.currentOwner();
        if (!still || still.id !== owner.id || still.email !== owner.email || still.sessionVersion !== owner.sessionVersion) {
            return {decision:'unavailable'};
        }
        return deps.registry.makeActivePermanent({
            intent, actorAccountId:still.id, authorizedOwner:true, reauthenticated:true, recovery:proof,
        });
    });
}

/** Server route entry point. Reauthentication supplies the actor. Proof arrives
 * exclusively through the locked control-database authority, never via a request.
 */
export function executeRegisteredPermanentPromotion(raw: unknown, deps: {
    gate: Gate;
    registry: Pick<PostgresControlRegistry,'makeActivePermanentWithAuthority'>;
}) {
    return withBackupReauthentication<Result>(raw, deps.gate, (command, owner) => {
        if (command.kind !== 'make-active-permanent') return Promise.resolve({decision:'unavailable'});
        const {kind: _kind, ...intent} = command;
        return deps.registry.makeActivePermanentWithAuthority({
            intent, actorAccountId:owner.id, authorizedOwner:true, reauthenticated:true,
        });
    });
}
