import 'server-only';
import type {Prisma,PrismaClient} from '@prisma/client';
import {emergencyClaimScope,quarantineIdentityDigest,type EmergencyQuarantineClaim,type EmergencyQuarantineEvidence} from './emergency-quarantine-registry';

/** Independently observed provider/physical identity; supplied only by a trusted
 * operator after checking the exact provisioned target. The offline owner proof
 * authorizes quarantine, not these technical assertions or opening traffic. */
export type EmergencyTargetProof={
    sourceResource:string;targetResource:string;database:string;systemIdentifier:string;operatorRole:string;runtimeRole:string;restoreRole:string;
    sourceUnavailable:true;separatePhysical:true;integrityVerified:true;schemaCompatible:true;restoreRoleClosed:true;runtimeRoleClosed:true;workersStopped:true;
};
const role=/^[a-z][a-z0-9_]{0,62}$/;
const physical=/^[0-9]{1,20}$/;
export function validEmergencyTargetProof(c:EmergencyQuarantineClaim,p:EmergencyTargetProof){
    return !!p&&typeof p.sourceResource==='string'&&p.sourceResource.length>0&&p.sourceResource!==p.targetResource&&p.targetResource===c.targetResource&&
        p.database===c.targetDatabase&&p.restoreRole===c.restoreRole&&physical.test(p.systemIdentifier)&&p.systemIdentifier===p.systemIdentifier.trim()&&
        [p.operatorRole,p.runtimeRole,p.restoreRole].every(s=>role.test(s)&&s===s.trim())&&new Set([p.operatorRole,p.runtimeRole,p.restoreRole]).size===3&&
        p.sourceUnavailable===true&&p.separatePhysical===true&&p.integrityVerified===true&&p.schemaCompatible===true&&p.restoreRoleClosed===true&&p.runtimeRoleClosed===true&&p.workersStopped===true;
}
const stop=()=>new Error('Emergency quarantine unavailable');
type Tx=Prisma.TransactionClient;
export async function assertEmergencyPhysicalGuard(tx:Tx,c:EmergencyQuarantineClaim,p:EmergencyTargetProof,allowRestoreOwner=false){
    const [id]=await tx.$queryRaw<Array<{database:string;actor:string;physical:string;owner:string}>>`
        SELECT current_database() AS database,current_user AS actor,(SELECT system_identifier::text FROM pg_control_system()) AS physical,
            pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()`;
    if(!id||id.database!==c.targetDatabase||id.actor!==p.operatorRole||id.physical!==p.systemIdentifier||!(id.owner===p.operatorRole||(allowRestoreOwner&&id.owner===p.restoreRole)))throw stop();
    const roles=await tx.$queryRaw<Array<{name:string;closed:boolean;ordinary:boolean;operator_member:boolean}>>`
        SELECT rolname AS name,NOT rolcanlogin AS closed,NOT(rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS ordinary,
            pg_has_role(rolname,${p.operatorRole},'MEMBER') AS operator_member
        FROM pg_roles WHERE rolname IN (${p.runtimeRole},${p.restoreRole})`;
    if(roles.length!==2||roles.some(r=>!r.closed||!r.ordinary||r.operator_member))throw stop();
    const [inherited]=await tx.$queryRaw<Array<{runtime_inherits_restore:boolean;restore_inherits_runtime:boolean}>>`
        SELECT pg_has_role(${p.runtimeRole},${p.restoreRole},'MEMBER') AS runtime_inherits_restore,
               pg_has_role(${p.restoreRole},${p.runtimeRole},'MEMBER') AS restore_inherits_runtime`;
    if(!inherited||inherited.runtime_inherits_restore||inherited.restore_inherits_runtime)throw stop();
    const [connections]=await tx.$queryRaw<Array<{sessions:number;other_sessions:number;prepared:number}>>`
        SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE usename IN (${p.runtimeRole},${p.restoreRole})) AS sessions,
               (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND backend_type='client backend') AS other_sessions,
               (SELECT count(*)::int FROM pg_prepared_xacts WHERE database=current_database()) AS prepared`;
    if(!connections||connections.sessions!==0||connections.other_sessions!==0||connections.prepared!==0)throw stop();
    return id.owner;
}
async function records(tx:Tx){
    return {accounts:await tx.user.count(),companies:await tx.company.count(),memberships:await tx.userCompany.count(),
        declarations:await tx.declaration.count(),comments:await tx.declarationComment.count()};
}
async function blocked(tx:Tx,p:EmergencyTargetProof){
    const [priv]=await tx.$queryRaw<Array<{runtime_db:boolean;restore_db:boolean;runtime_schema:boolean;restore_schema:boolean}>>`
        SELECT has_database_privilege(${p.runtimeRole},current_database(),'CONNECT') AS runtime_db,
            has_database_privilege(${p.restoreRole},current_database(),'CONNECT') AS restore_db,
            has_schema_privilege(${p.runtimeRole},'mrnode_recovery_quarantine','USAGE') AS runtime_schema,
            has_schema_privilege(${p.restoreRole},'mrnode_recovery_quarantine','USAGE') AS restore_schema`;
    if(!priv||priv.runtime_db||priv.restore_db||priv.runtime_schema||priv.restore_schema)return false;
    const [users,companies,memberships,google,resets,registration,invites,syncJobs,restoreJobs,unpaused,locks,gates]=await Promise.all([
        tx.user.count({where:{OR:[{recoveryLockedAt:null},{passwordHash:{not:null}},{role:{not:'BROKER'}},{companyId:{not:null}},{activeCompanyId:{not:null}}]}}),
        tx.company.count({where:{OR:[{recoveryLockedAt:null},{isActive:true},{customsToken:{not:null}}]}}),tx.userCompany.count({where:{isActive:true}}),tx.googleIdentity.count(),tx.passwordReset.count(),
        tx.registrationChallenge.count(),tx.companyInvitation.count({where:{OR:[{status:'PENDING'},{emailCodeHash:{not:null}},{registrationVerifiedUserId:{not:null}}]}}),
        tx.syncJob.count({where:{status:'processing'}}),tx.declarationRestoreJob.count({where:{status:{in:['queued','running']}}}),
        tx.backgroundSyncState.count({where:{OR:[{pausedAt:null},{nextRunAt:{not:null}},{nextListAt:{not:null}}]}}),
        tx.operationLock.count(),tx.backgroundSyncGate.count({where:{OR:[{leaseId:{not:null}},{leaseUntil:{not:null}},{activeCompanyId:{not:null}}]}}),
    ]);
    return [users,companies,memberships,google,resets,registration,invites,syncJobs,restoreJobs,unpaused,locks,gates].every(n=>n===0);
}
/** Only an already claimed isolated candidate. Authorization data is invalidated
 * in the recovered copy, not the source or owner's local encrypted archive.
 * No client data/credentials returned. CONNECT is revoked in addition to role
 * NOLOGIN; catalog activation is intentionally not implemented here. */
export async function quarantineEmergencyTarget(input:{db:Pick<PrismaClient,'$transaction'>;claim:EmergencyQuarantineClaim;
    proveTarget(claim:EmergencyQuarantineClaim):Promise<EmergencyTargetProof|null>;signal:AbortSignal}):Promise<EmergencyQuarantineEvidence|null>{
    try{
        const c=emergencyClaimScope(input.claim);if(!c||input.signal.aborted)return null;
        const p=await input.proveTarget(c);if(!p||!validEmergencyTargetProof(c,p)||input.signal.aborted)return null;
        const result=await input.db.$transaction(async tx=>{
            await assertEmergencyPhysicalGuard(tx,c,p,true);
            // Authorization and queued work tables only. Declarations and comments
            // are never edited, and their counts must be unchanged in the same tx.
            await tx.$executeRaw`LOCK TABLE "User", "Company", "UserCompany", "GoogleIdentity", "PasswordReset", "CompanyInvitation", "RegistrationChallenge", "BackgroundSyncState", "BackgroundSyncGate", "SyncJob", "DeclarationRestoreJob", "OperationLock", "Declaration", "DeclarationComment" IN ACCESS EXCLUSIVE MODE`;
            const previousOwner=await assertEmergencyPhysicalGuard(tx,c,p,true);
            const previous=await records(tx),instant=new Date();
            if(await tx.user.count({where:{sessionVersion:{gte:2147483647}}})!==0||input.signal.aborted)throw stop();
            // Dynamic identifiers are restricted by exact restore name / role format above.
            // The temporary restore role must no longer own the database; it remains closed.
            if(previousOwner===p.restoreRole)await tx.$executeRawUnsafe(`ALTER DATABASE "${c.targetDatabase}" OWNER TO "${p.operatorRole}"`);
            await tx.$executeRawUnsafe(`REVOKE CONNECT ON DATABASE "${c.targetDatabase}" FROM PUBLIC, "${p.runtimeRole}", "${p.restoreRole}"`);
            // A second attempt fails the CREATE and rolls back; no unverified repeat.
            await tx.$executeRaw`CREATE SCHEMA mrnode_recovery_quarantine`;
            await tx.$executeRawUnsafe(`REVOKE ALL ON SCHEMA mrnode_recovery_quarantine FROM PUBLIC, "${p.runtimeRole}", "${p.restoreRole}"`);
            await tx.$executeRaw`CREATE TABLE mrnode_recovery_quarantine.marker(
                claim_id uuid PRIMARY KEY,restore_id uuid NOT NULL,identity_digest text NOT NULL CHECK(identity_digest ~ '^[a-f0-9]{64}$'),
                records jsonb NOT NULL CHECK(jsonb_typeof(records)='object'),checked_at timestamptz NOT NULL,
                requires_reapproval boolean NOT NULL CHECK(requires_reapproval),requires_auth_secret_rotation boolean NOT NULL CHECK(requires_auth_secret_rotation)
            )`;
            await tx.$executeRawUnsafe(`REVOKE ALL ON TABLE mrnode_recovery_quarantine.marker FROM PUBLIC, "${p.runtimeRole}", "${p.restoreRole}"`);
            await tx.$executeRaw`CREATE TABLE mrnode_recovery_quarantine.reapproval(
                decision_id uuid PRIMARY KEY,decision_digest text NOT NULL UNIQUE CHECK(decision_digest ~ '^[a-f0-9]{64}$'),
                claim_id uuid NOT NULL REFERENCES mrnode_recovery_quarantine.marker(claim_id),
                account_id text NOT NULL,company_id text,approval_kind text NOT NULL,
                target_evidence_digest text NOT NULL CHECK(target_evidence_digest ~ '^[a-f0-9]{64}$'),
                applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
            )`;
            await tx.$executeRawUnsafe(`REVOKE ALL ON TABLE mrnode_recovery_quarantine.reapproval FROM PUBLIC, "${p.runtimeRole}", "${p.restoreRole}"`);
            await tx.userCompany.updateMany({data:{isActive:false}});
            await tx.user.updateMany({data:{recoveryLockedAt:instant,passwordHash:null,role:'BROKER',companyId:null,activeCompanyId:null,sessionVersion:{increment:1}}});
            // Keep declarations, company/account IDs and historical membership roles.
            // The old token is an access credential, not a declaration. Remove it
            // from the candidate without reading/decrypting it; the unchanged
            // encrypted archive preserves the original. Require a new token.
            await tx.company.updateMany({data:{recoveryLockedAt:instant,isActive:false,customsToken:null}});
            await tx.googleIdentity.deleteMany({});await tx.passwordReset.deleteMany({});await tx.registrationChallenge.deleteMany({});
            await tx.companyInvitation.updateMany({where:{status:'PENDING'},data:{status:'EXPIRED',expiresAt:instant}});
            await tx.companyInvitation.updateMany({data:{emailCodeHash:null,emailCodeExpiresAt:null,registrationVerifiedUserId:null}});
            await tx.backgroundSyncState.updateMany({data:{pausedAt:instant,nextRunAt:null,nextListAt:null,blockedReason:'emergency-reapproval-required'}});
            await tx.backgroundSyncGate.updateMany({data:{leaseId:null,leaseUntil:null,activeCompanyId:null}});
            await tx.syncJob.updateMany({where:{status:'processing'},data:{status:'cancelled',cancelledAt:instant,errorMessage:'Аварійне відновлення: потрібне повторне підтвердження доступу'}});
            await tx.declarationRestoreJob.updateMany({where:{status:{in:['queued','running']}},data:{status:'failed',leaseId:null,leaseUntil:null,finishedAt:instant,lastError:'Аварійне відновлення: потрібне повторне підтвердження доступу'}});
            await tx.operationLock.deleteMany({});
            if(JSON.stringify(await records(tx))!==JSON.stringify(previous)||!await blocked(tx,p)||input.signal.aborted)throw stop();
            await assertEmergencyPhysicalGuard(tx,c,p);
            const digest=quarantineIdentityDigest(c,p.systemIdentifier,p.runtimeRole);
            const [row]=await tx.$queryRaw<Array<{checked_at:Date}>>`INSERT INTO mrnode_recovery_quarantine.marker(claim_id,restore_id,identity_digest,records,checked_at,requires_reapproval,requires_auth_secret_rotation)
                VALUES(${c.claimId}::uuid,${c.restoreId}::uuid,${digest},${JSON.stringify(previous)}::jsonb,clock_timestamp(),true,true) RETURNING checked_at`;
            return {claimId:c.claimId,restoreId:c.restoreId,checkedAtMs:row.checked_at.getTime(),identityDigest:digest,records:previous,
                allAccessClosed:true as const,oldCredentialsRevoked:true as const,workersBlocked:true as const,requiresReapproval:true as const};
        },{isolationLevel:'Serializable',timeout:30000});
        // Confirmation is independently re-read (fresh transaction), not inferred
        // from previous successful execution alone. No second mutation on mismatch.
        const final=await input.proveTarget(c);if(!final||!validEmergencyTargetProof(c,final)||final.systemIdentifier!==p.systemIdentifier||final.runtimeRole!==p.runtimeRole||final.operatorRole!==p.operatorRole||input.signal.aborted)return null;
        return await input.db.$transaction(async tx=>{
            await assertEmergencyPhysicalGuard(tx,c,final);
            const [m]=await tx.$queryRaw<Array<{identity_digest:string;records:unknown;requires_reapproval:boolean;requires_auth_secret_rotation:boolean}>>`SELECT identity_digest,records,requires_reapproval,requires_auth_secret_rotation FROM mrnode_recovery_quarantine.marker
                WHERE claim_id=${c.claimId}::uuid AND restore_id=${c.restoreId}::uuid`;
            return m&&m.identity_digest===result.identityDigest&&m.requires_reapproval&&m.requires_auth_secret_rotation&&m.records!==null&&typeof m.records==='object'&&Object.keys(m.records).length===Object.keys(result.records).length&&
                Object.entries(result.records).every(([key,value])=>(m.records as Record<string,unknown>)[key]===value)&&
                JSON.stringify(await records(tx))===JSON.stringify(result.records)&&await blocked(tx,final)&&!input.signal.aborted?result:null;
        },{isolationLevel:'RepeatableRead',timeout:15000});
    }catch{return null;}
}
