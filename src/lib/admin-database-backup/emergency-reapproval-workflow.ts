import 'server-only';
import {readEmergencyReapproval,type SignedIndependentReapprovalEvidence} from './emergency-reapproval-policy';
import type {EmergencyReapprovalClaim,PostgresEmergencyReapproval} from './emergency-reapproval-registry';
import type {FreshAccountMaterial} from './emergency-reapproval-target';
type Evidence={decisionId:string;decisionDigest:string;targetEvidenceDigest:string;checkedAtMs:number};
/** Trusted isolated operator only. Never an app/web session action. A claimed
 * incomplete effect requires explicit reconciliation; no retry loop. */
export function createEmergencyReapprovalWorkflow(deps:{
    registry:Pick<PostgresEmergencyReapproval,'claim'|'markVerified'>;
    verifyCurrentEvidence(decision:EmergencyReapprovalClaim['decision']):Promise<SignedIndependentReapprovalEvidence|null>;
    apply(claim:EmergencyReapprovalClaim,material:FreshAccountMaterial|undefined,signal:AbortSignal):Promise<Evidence|null>;
}){
    return async(raw:unknown,signature:unknown,material:FreshAccountMaterial|undefined,signal:AbortSignal)=>{
        try{
            const d=readEmergencyReapproval(raw);
            if(!d||signal.aborted)return null;
            const verified=await deps.verifyCurrentEvidence(d);
            if(!verified||signal.aborted)return null;
            const claim=await deps.registry.claim(d,signature,verified);
            if(!claim||signal.aborted)return null;
            const applied=await deps.apply(claim,material,signal);
            if(!applied||signal.aborted||!await deps.registry.markVerified(claim,applied))return null;
            return {status:'reapproved' as const,decisionId:d.decisionId,activeConnectionChanged:false as const,requiresSecretRotation:true as const};
        }catch{return null;}
    };
}
