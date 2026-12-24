import 'server-only';
import type {PostgresRestoreRequests,RestoredCandidateObservation,RestoreReservation} from './restore-request';
type Target={resource:string;database:string;role:string};
/** The observer must use provisioned independent access, safely close only the
 * actual temporary target role and verify current access authority. It must
 * never open runtime login or modify source records. No proof from browser. */
export async function verifyAndRegisterRestoredCandidate(input:{
    registry:Pick<PostgresRestoreRequests,'pendingTarget'|'registerVerifiedCandidate'>;
    reservation:RestoreReservation;
    observe(target:Target,reservation:RestoreReservation,signal:AbortSignal):Promise<RestoredCandidateObservation|null>;
    signal:AbortSignal;
}):Promise<boolean>{
    try{
        if(input.signal.aborted)return false;
        const target=await input.registry.pendingTarget(input.reservation);
        if(!target||input.signal.aborted)return false;
        const observation=await input.observe(target,input.reservation,input.signal);
        if(!observation||input.signal.aborted||observation.targetResource!==target.resource||
            observation.targetDatabase!==target.database)return false;
        const catalog=await input.registry.registerVerifiedCandidate({
            reservation:input.reservation,observation,label:'Відновлена копія',
        });
        return !!catalog&&catalog.activeDatabaseId===input.reservation.sourceEntryId&&
            catalog.entries.some(e=>e.id===input.reservation.targetEntryId&&e.state==='restored'&&e.managed);
    }catch{return false;}
}
