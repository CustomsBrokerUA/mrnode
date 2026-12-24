import 'server-only';
import {createHash,type KeyObject} from 'node:crypto';
import type {Prisma,PrismaClient} from '@prisma/client';
import {z} from 'zod';
import {GOOGLE_ADMIN_EMAIL as ADMIN_EMAIL,DEMO_EMAIL} from '../google-auth-policy';
import {assertEmergencyPhysicalGuard,validEmergencyTargetProof,type EmergencyTargetProof} from './emergency-quarantine-target';
import {emergencyClaimScope,quarantineIdentityDigest} from './emergency-quarantine-registry';
import {readEmergencyReapproval,reapprovalDigest,reapprovalCommitment,verifyIndependentReapprovalEvidence,type SignedIndependentReapprovalEvidence} from './emergency-reapproval-policy';
import type {EmergencyReapprovalClaim} from './emergency-reapproval-registry';
type Tx=Prisma.TransactionClient;
const stop=()=>new Error('Emergency reapproval unavailable');
const email=z.string().email().max(254).refine(s=>s===s.toLowerCase()&&s===s.trim());
const freshHash=/^\$2[ab]\$1[0-4]\$[./A-Za-z0-9]{53}$/;
/** Already freshly established credential, never the restored credential.
 * Trusted operator supplies material from independently verified flow; this
 * implementation does not itself collect a password or contact users. */
export type FreshAccountMaterial={email:string;passwordHash:string};
export async function assertReapprovalTargetClosed(tx:Tx,c:{quarantine:EmergencyReapprovalClaim['quarantine'];decision:{quarantineDigest:string}},p:EmergencyTargetProof){
    await assertEmergencyPhysicalGuard(tx,c.quarantine,p);
    const [marker]=await tx.$queryRaw<Array<{identity_digest:string;requires_reapproval:boolean;requires_auth_secret_rotation:boolean}>>`SELECT identity_digest,requires_reapproval,requires_auth_secret_rotation
        FROM mrnode_recovery_quarantine.marker WHERE claim_id=${c.quarantine.claimId}::uuid AND restore_id=${c.quarantine.restoreId}::uuid`;
    if(!marker||!marker.requires_reapproval||!marker.requires_auth_secret_rotation||marker.identity_digest!==c.decision.quarantineDigest||
        marker.identity_digest!==quarantineIdentityDigest(c.quarantine,p.systemIdentifier,p.runtimeRole))throw stop();
    const [priv]=await tx.$queryRaw<Array<{runtime_db:boolean;restore_db:boolean;runtime_schema:boolean;restore_schema:boolean}>>`
        SELECT has_database_privilege(${p.runtimeRole},current_database(),'CONNECT') AS runtime_db,
            has_database_privilege(${p.restoreRole},current_database(),'CONNECT') AS restore_db,
            has_schema_privilege(${p.runtimeRole},'mrnode_recovery_quarantine','USAGE') AS runtime_schema,
            has_schema_privilege(${p.restoreRole},'mrnode_recovery_quarantine','USAGE') AS restore_schema`;
    if(!priv||priv.runtime_db||priv.restore_db||priv.runtime_schema||priv.restore_schema||
        await tx.company.count({where:{customsToken:{not:null}}})||
        await tx.backgroundSyncState.count({where:{OR:[{pausedAt:null},{nextRunAt:{not:null}},{nextListAt:{not:null}}]}})||
        await tx.backgroundSyncGate.count({where:{OR:[{leaseId:{not:null}},{leaseUntil:{not:null}},{activeCompanyId:{not:null}}]}})||
        await tx.syncJob.count({where:{status:'processing'}})||await tx.declarationRestoreJob.count({where:{status:{in:['queued','running']}}}))throw stop();
}
async function assertApprovedAccount(tx:Tx,c:EmergencyReapprovalClaim,approvalId:string){
    const [m]=await tx.$queryRaw<Array<{decision_id:string}>>`SELECT decision_id::text FROM mrnode_recovery_quarantine.reapproval
        WHERE decision_id=${approvalId}::uuid AND claim_id=${c.quarantine.claimId}::uuid AND account_id=${c.decision.accountId} AND company_id IS NULL`;
    const user=await tx.user.findUnique({where:{id:c.decision.accountId},select:{recoveryLockedAt:true,passwordHash:true,role:true}});
    if(!m||!user||user.recoveryLockedAt||!user.passwordHash||user.role!=='BROKER')throw stop();
}
export async function applyEmergencyReapproval(input:{db:Pick<PrismaClient,'$transaction'>;claim:EmergencyReapprovalClaim;
    proveTarget(q:EmergencyReapprovalClaim['quarantine']):Promise<EmergencyTargetProof|null>;
    verifyCurrentEvidence(d:EmergencyReapprovalClaim['decision']):Promise<SignedIndependentReapprovalEvidence|null>;evidencePublicKey:KeyObject|string;
    freshAccount?:FreshAccountMaterial;signal:AbortSignal}){
    try{
        const c=input.claim,d=readEmergencyReapproval(c.decision),q=emergencyClaimScope(c.quarantine);
        if(!d||!q||input.signal.aborted||c.decisionDigest!==reapprovalDigest(d)||q.claimId!==d.claimId||q.restoreId!==d.restoreId||q.receiptId!==d.receiptId||
            q.installationId!==d.installationId||q.catalogRevision!==d.catalogRevision||q.keyGeneration!==d.keyGeneration)return null;
        const independentlyVerified=verifyIndependentReapprovalEvidence(d,await input.verifyCurrentEvidence(d),input.evidencePublicKey);
        if(!independentlyVerified||independentlyVerified.fingerprint===q.ownerFingerprint)return null;
        const p=await input.proveTarget(q);if(!p||!validEmergencyTargetProof(q,p)||input.signal.aborted)return null;
        const material=input.freshAccount;
        if(d.kind!=='company-access'){
            if(!material||!email.safeParse(material.email).success||!freshHash.test(material.passwordHash)||
                reapprovalCommitment(d.decisionId,'email',material.email)!==d.emailCommitment||
                reapprovalCommitment(d.decisionId,'fresh-credential',material.passwordHash)!==d.credentialCommitment||
                material.email===DEMO_EMAIL||
                (d.kind==='owner-account'?(d.accountId!==c.registeredOwnerId||material.email!==ADMIN_EMAIL):
                    (d.accountId===c.registeredOwnerId||material.email===ADMIN_EMAIL)))return null;
        }else if(material)return null;
        // Idempotence is deliberately NOT automatic. The control claim exists
        // before the target side effect; a lost receipt requires reconciliation.
        const result=await input.db.$transaction(async tx=>{
            await assertReapprovalTargetClosed(tx,c,p);
            await tx.$executeRaw`LOCK TABLE "User", "Company", "UserCompany", "GoogleIdentity", "PasswordReset", "CompanyInvitation", "RegistrationChallenge", "Declaration", "DeclarationComment" IN ACCESS EXCLUSIVE MODE`;
            await assertReapprovalTargetClosed(tx,c,p);
            const previous={declarations:await tx.declaration.count(),comments:await tx.declarationComment.count()};
            if(input.signal.aborted||d.expiresAt<=Date.now())throw stop();
            if(d.kind==='company-access'){
                await assertApprovedAccount(tx,c,d.accountApprovalId);
                const company=await tx.company.findUnique({where:{id:d.companyId},select:{recoveryLockedAt:true,deletedAt:true,customsToken:true}});
                if(!company||company.deletedAt||company.customsToken)throw stop();
                const activeOwners=await tx.userCompany.count({where:{companyId:d.companyId,role:'OWNER',isActive:true,user:{recoveryLockedAt:null}}});
                if(company.recoveryLockedAt){
                    if(d.role!=='OWNER'||activeOwners!==0)throw stop();
                    // Current company authority has been separately verified.
                    // Only this company becomes eligible; tokens remain absent,
                    // the worker stays blocked, other companies stay locked.
                    const unlocked=await tx.company.updateMany({where:{id:d.companyId,recoveryLockedAt:company.recoveryLockedAt,deletedAt:null,customsToken:null},
                        data:{recoveryLockedAt:null,isActive:true}});
                    if(unlocked.count!==1)throw stop();
                }else if(activeOwners===0)throw stop();
                const old=await tx.userCompany.findUnique({where:{userId_companyId:{userId:d.accountId,companyId:d.companyId}}});
                if(old?.isActive)throw stop();
                await tx.userCompany.upsert({where:{userId_companyId:{userId:d.accountId,companyId:d.companyId}},
                    create:{userId:d.accountId,companyId:d.companyId,role:d.role,isActive:true},update:{role:d.role,isActive:true}});
            }else{
                const account=await tx.user.findUnique({where:{id:d.accountId},select:{recoveryLockedAt:true,passwordHash:true,sessionVersion:true,role:true}});
                if(!account?.recoveryLockedAt||account.passwordHash||account.role!=='BROKER'||account.sessionVersion>=2147483647||!material||
                    await tx.userCompany.count({where:{userId:d.accountId,isActive:true}})||
                    await tx.googleIdentity.count({where:{userId:d.accountId}})||await tx.passwordReset.count({where:{userId:d.accountId}}))throw stop();
                const collision=await tx.user.count({where:{id:{not:d.accountId},email:{equals:material.email,mode:'insensitive'}}});
                if(collision)throw stop();
                const unlocked=await tx.user.updateMany({where:{id:d.accountId,recoveryLockedAt:account.recoveryLockedAt,sessionVersion:account.sessionVersion,passwordHash:null,role:'BROKER'},
                    data:{recoveryLockedAt:null,email:material.email,passwordHash:material.passwordHash,sessionVersion:{increment:1}}});
                if(unlocked.count!==1)throw stop();
            }
            await assertReapprovalTargetClosed(tx,c,p);
            if(await tx.declaration.count()!==previous.declarations||await tx.declarationComment.count()!==previous.comments||input.signal.aborted)throw stop();
            const digest=createHash('sha256').update(JSON.stringify(['MRNODE_EMERGENCY_REAPPROVED_TARGET_V1',c.decisionDigest,d.quarantineDigest,d.decisionId,p.systemIdentifier])).digest('hex');
            const [row]=await tx.$queryRaw<Array<{applied_at:Date}>>`INSERT INTO mrnode_recovery_quarantine.reapproval(decision_id,decision_digest,claim_id,account_id,company_id,approval_kind,target_evidence_digest)
                VALUES(${d.decisionId}::uuid,${c.decisionDigest},${d.claimId}::uuid,${d.accountId},${d.kind==='company-access'?d.companyId:null},${d.kind},${digest}) RETURNING applied_at`;
            return {decisionId:d.decisionId,decisionDigest:c.decisionDigest,targetEvidenceDigest:digest,checkedAtMs:row.applied_at.getTime(),previous};
        },{isolationLevel:'Serializable',timeout:30000});
        const next=await input.proveTarget(q);
        if(!next||!validEmergencyTargetProof(q,next)||p.systemIdentifier!==next.systemIdentifier||p.runtimeRole!==next.runtimeRole||p.operatorRole!==next.operatorRole||input.signal.aborted)return null;
        return await input.db.$transaction(async tx=>{
            await assertReapprovalTargetClosed(tx,c,next);
            const [m]=await tx.$queryRaw<Array<{target_evidence_digest:string}>>`SELECT target_evidence_digest FROM mrnode_recovery_quarantine.reapproval WHERE decision_id=${d.decisionId}::uuid
              AND decision_digest=${c.decisionDigest} AND claim_id=${d.claimId}::uuid AND account_id=${d.accountId} AND company_id IS NOT DISTINCT FROM ${d.kind==='company-access'?d.companyId:null}`;
            if(!m||m.target_evidence_digest!==result.targetEvidenceDigest||await tx.declaration.count()!==result.previous.declarations||
                await tx.declarationComment.count()!==result.previous.comments||input.signal.aborted)return null;
            if(d.kind==='company-access'){
                await assertApprovedAccount(tx,c,d.accountApprovalId);
                const entry=await tx.userCompany.findUnique({where:{userId_companyId:{userId:d.accountId,companyId:d.companyId}},include:{company:{select:{recoveryLockedAt:true,customsToken:true,deletedAt:true}}}});
                if(!entry?.isActive||entry.role!==d.role||entry.company.recoveryLockedAt||entry.company.customsToken||entry.company.deletedAt)return null;
            }else{
                const account=await tx.user.findUnique({where:{id:d.accountId},select:{email:true,passwordHash:true,recoveryLockedAt:true,role:true}});
                if(!account||account.recoveryLockedAt||account.email!==material?.email||account.passwordHash!==material.passwordHash||account.role!=='BROKER'||
                    await tx.userCompany.count({where:{userId:d.accountId,isActive:true}}))return null;
            }
            const {previous:_,...proof}=result;return proof;
        },{isolationLevel:'RepeatableRead',timeout:15000});
    }catch{return null;}
}
