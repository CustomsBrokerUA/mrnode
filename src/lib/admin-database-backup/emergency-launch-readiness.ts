import 'server-only';
import {createHash} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {GOOGLE_ADMIN_EMAIL,DEMO_EMAIL} from '../google-auth-policy';
import {assertReapprovalTargetClosed} from './emergency-reapproval-target';
import {validEmergencyTargetProof,type EmergencyTargetProof} from './emergency-quarantine-target';
import {reapprovalCommitment,reapprovalDigest} from './emergency-reapproval-policy';
import {emergencyApprovalDigest,type EmergencyReapprovalSnapshot} from './emergency-reapproval-registry';
const hex=/^[a-f0-9]{64}$/;
/** Read-only preflight. Successful result does NOT grant role connection,
 * change the catalog or authorize traffic. Hosted operator must hold the
 * independent control lock/fences through separate release admission. */
export async function inspectEmergencyLaunchReadiness(input:{
    db:Pick<PrismaClient,'$transaction'>;
    readIndependentApprovals():Promise<EmergencyReapprovalSnapshot|null>;
    proveTarget(q:EmergencyReapprovalSnapshot['quarantine']):Promise<EmergencyTargetProof|null>;
    signal:AbortSignal;
}){
    try{
        const first=await input.readIndependentApprovals();
        if(!first||input.signal.aborted||first.approvalDigest!==emergencyApprovalDigest(first.approvals)||!hex.test(first.quarantineDigest))return null;
        const q=first.quarantine,p=await input.proveTarget(q);
        if(!p||!validEmergencyTargetProof(q,p)||input.signal.aborted)return null;
        const check=await input.db.$transaction(async tx=>{
            await assertReapprovalTargetClosed(tx,{quarantine:q,decision:{quarantineDigest:first.quarantineDigest}},p);
            const [baseline]=await tx.$queryRaw<Array<{records:{accounts:number;companies:number;memberships:number;declarations:number;comments:number}}>>`
                SELECT records FROM mrnode_recovery_quarantine.marker WHERE claim_id=${q.claimId}::uuid AND restore_id=${q.restoreId}::uuid`;
            if(!baseline||!baseline.records)return null;
            const markers=await tx.$queryRaw<Array<{decision_id:string;decision_digest:string;target_evidence_digest:string;account_id:string;company_id:string|null;approval_kind:string}>>`
                SELECT decision_id::text,decision_digest,target_evidence_digest,account_id,company_id,approval_kind FROM mrnode_recovery_quarantine.reapproval WHERE claim_id=${q.claimId}::uuid`;
            if(markers.length!==first.approvals.length||await tx.googleIdentity.count()||await tx.passwordReset.count()||await tx.registrationChallenge.count()||
                await tx.companyInvitation.count({where:{OR:[{status:'PENDING'},{emailCodeHash:{not:null}},{registrationVerifiedUserId:{not:null}}]}})||
                await tx.operationLock.count())return null;
            const users=await tx.user.findMany({select:{id:true,email:true,passwordHash:true,recoveryLockedAt:true,role:true,companyId:true,activeCompanyId:true}});
            const companies=await tx.company.findMany({select:{id:true,recoveryLockedAt:true,isActive:true,deletedAt:true,customsToken:true}});
            const memberships=await tx.userCompany.findMany({where:{isActive:true},select:{userId:true,companyId:true,role:true}});
            if(users.length!==baseline.records.accounts||companies.length!==baseline.records.companies||await tx.userCompany.count()<baseline.records.memberships||
                await tx.declaration.count()!==baseline.records.declarations||await tx.declarationComment.count()!==baseline.records.comments)return null;
            const accountApprovals=first.approvals.filter(a=>a.decision.kind!=='company-access'),grantApprovals=first.approvals.filter(a=>a.decision.kind==='company-access');
            if(new Set(accountApprovals.map(a=>a.decision.accountId)).size!==accountApprovals.length||memberships.length!==grantApprovals.length||
                accountApprovals.filter(a=>a.decision.kind==='owner-account'&&a.decision.accountId===first.registeredOwnerId).length!==1)return null;
            for(const a of first.approvals){
                const d=a.decision,expected=createHash('sha256').update(JSON.stringify(['MRNODE_EMERGENCY_REAPPROVED_TARGET_V1',a.decisionDigest,first.quarantineDigest,d.decisionId,p.systemIdentifier])).digest('hex');
                if(a.decisionDigest!==reapprovalDigest(d)||a.targetEvidenceDigest!==expected||d.claimId!==q.claimId||d.restoreId!==q.restoreId||d.receiptId!==q.receiptId||
                    d.installationId!==q.installationId||d.catalogRevision!==q.catalogRevision||d.keyGeneration!==q.keyGeneration||d.quarantineDigest!==first.quarantineDigest||
                    !markers.some(m=>m.decision_id===d.decisionId&&m.decision_digest===a.decisionDigest&&m.target_evidence_digest===expected&&m.account_id===d.accountId&&m.approval_kind===d.kind&&
                        m.company_id===(d.kind==='company-access'?d.companyId:null)))return null;
                if(d.kind==='company-access'){
                    if(!accountApprovals.some(x=>x.decision.decisionId===d.accountApprovalId&&x.decision.accountId===d.accountId)||
                        !memberships.some(m=>m.userId===d.accountId&&m.companyId===d.companyId&&m.role===d.role))return null;
                }
            }
            for(const u of users){
                const match=accountApprovals.find(a=>a.decision.accountId===u.id)?.decision;
                if(u.role!=='BROKER'||u.companyId||u.activeCompanyId)return null;
                if(!match){if(!u.recoveryLockedAt||u.passwordHash)return null;continue;}
                if(match.kind==='company-access'||u.recoveryLockedAt||!u.passwordHash||u.email===DEMO_EMAIL||
                    (match.kind==='owner-account'?(u.id!==first.registeredOwnerId||u.email!==GOOGLE_ADMIN_EMAIL):(u.id===first.registeredOwnerId||u.email===GOOGLE_ADMIN_EMAIL))||
                    reapprovalCommitment(match.decisionId,'email',u.email)!==match.emailCommitment||
                    reapprovalCommitment(match.decisionId,'fresh-credential',u.passwordHash)!==match.credentialCommitment)return null;
            }
            if(users.filter(u=>!u.recoveryLockedAt).length!==accountApprovals.length)return null;
            for(const c of companies){
                const hasOwner=grantApprovals.some(a=>a.decision.kind==='company-access'&&a.decision.companyId===c.id&&a.decision.role==='OWNER');
                if(c.customsToken|| (hasOwner?(c.recoveryLockedAt||!c.isActive||c.deletedAt):(!c.recoveryLockedAt||c.isActive)))return null;
            }
            if(grantApprovals.some(a=>{const d=a.decision;return d.kind==='company-access'&&!companies.some(c=>c.id===d.companyId&&!c.recoveryLockedAt);}))return null;
            await assertReapprovalTargetClosed(tx,{quarantine:q,decision:{quarantineDigest:first.quarantineDigest}},p);
            return {approvedAccounts:accountApprovals.length,lockedAccounts:users.length-accountApprovals.length,approvedMemberships:grantApprovals.length,
                declarations:baseline.records.declarations,comments:baseline.records.comments};
        },{isolationLevel:'RepeatableRead',timeout:30000});
        if(!check||input.signal.aborted)return null;
        const last=await input.readIndependentApprovals(),lastTarget=await input.proveTarget(q);
        if(!last||last.approvalDigest!==first.approvalDigest||last.quarantine.claimId!==q.claimId||last.quarantineDigest!==first.quarantineDigest||
            !lastTarget||!validEmergencyTargetProof(q,lastTarget)||lastTarget.systemIdentifier!==p.systemIdentifier||lastTarget.runtimeRole!==p.runtimeRole||lastTarget.operatorRole!==p.operatorRole||input.signal.aborted)return null;
        return {claimId:q.claimId,restoreId:q.restoreId,approvalDigest:first.approvalDigest,checkedAtMs:Date.now(),...check,
            readyForSeparateReleaseAuthorization:true as const,runtimeStillClosed:true as const,requiresSourceFenceAndSecretRotation:true as const};
    }catch{return null;}
}
