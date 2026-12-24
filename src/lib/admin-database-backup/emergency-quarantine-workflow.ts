import 'server-only';
import type {OwnerRecoveryChallenge} from './offline-owner-recovery';
import type {PostgresEmergencyQuarantine,EmergencyQuarantineClaim} from './emergency-quarantine-registry';
import type {quarantineEmergencyTarget} from './emergency-quarantine-target';
/** Composed only in the independent operator. No app login, no ambient DB,
 * no auto-retry. The trusted adapter connects to a pinned separate target. */
export function createEmergencyQuarantineWorkflow(input:{registry:Pick<PostgresEmergencyQuarantine,'claim'|'markQuarantined'>;
    quarantine(claim:EmergencyQuarantineClaim,signal:AbortSignal):ReturnType<typeof quarantineEmergencyTarget>}){
    return async(challenge:OwnerRecoveryChallenge,signal:AbortSignal)=>{
        try{
            if(signal.aborted||challenge.purpose!=='quarantine-isolated')return false;
            const claim=await input.registry.claim(challenge);
            if(!claim||signal.aborted)return false;
            const observed=await input.quarantine(claim,signal);
            if(!observed||signal.aborted)return false;
            return await input.registry.markQuarantined(claim,observed);
        }catch{return false;}
    };
}
