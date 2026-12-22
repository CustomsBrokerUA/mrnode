import 'server-only';
import type {PostgresControlRegistry} from './control-registry';
type Claim=NonNullable<Awaited<ReturnType<PostgresControlRegistry['claimDeletion']>>>;
type Observation={targetResource:string;targetDatabase:string;activeId:string;separatePhysical:boolean;targetFenced:boolean;activeHealthy:boolean;
    activeRecoveryVerified:boolean;targetAbsent:boolean};
/** One exact provider effect, only after durable admission. Adapter must own
 * exclusive provider/connection authority and reobserve *physical* identity.
 * If provider deletion is unavailable/unknown, retain deleting state and
 * claim for manual reconciliation. Never retry or infer absence from timeout. */
export async function runIndependentDeletion(input:{
    registry:Pick<PostgresControlRegistry,'claimDeletion'|'completeDeletion'>;deletionId:string;
    observe(claim:Claim):Promise<Observation|null>;
    removeExactInactiveTarget(claim:Claim):Promise<void>;
}):Promise<'complete'|'reconcile'|'not-claimed'>{
    try{
        const claim=await input.registry.claimDeletion(input.deletionId);
        if(!claim)return 'not-claimed';
        const exact=(o:Observation|null)=>o?.targetResource===claim.targetResource&&o.targetDatabase===claim.targetDatabase&&o.activeId===claim.activeId&&
            o.separatePhysical===true&&o.targetFenced===true&&o.activeHealthy===true&&o.activeRecoveryVerified===true;
        const before=await input.observe(claim);
        if(!exact(before)||before?.targetAbsent!==false)return 'reconcile';
        await input.removeExactInactiveTarget(claim);
        const after=await input.observe(claim);
        if(!exact(after)||after?.targetAbsent!==true)return 'reconcile';
        return await input.registry.completeDeletion({deletionId:claim.deletionId,targetResource:claim.targetResource,targetDatabase:claim.targetDatabase,
            physicallyAbsent:true,activeHealthy:true})?'complete':'reconcile';
    }catch{return 'reconcile';}
}
