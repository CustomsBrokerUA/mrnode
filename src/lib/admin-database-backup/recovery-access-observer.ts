import 'server-only';
import {createHmac,timingSafeEqual} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import type {AccessSnapshot} from './recovery-access';
const validId=/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const accountRoles=new Set(['ADMIN','BROKER','MANAGER']);
const memberRoles=new Set(['OWNER','MEMBER','VIEWER']);
function canonical(value:unknown):unknown{
    if(value instanceof Date)return value.toISOString();
    if(Array.isArray(value))return value.map(canonical);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)]));
    if(value===undefined)return null;
    return value;
}
function digest(key:Buffer,domain:string,value:unknown){return createHmac('sha256',key).update(domain+'\0').update(JSON.stringify(canonical(value)),'utf8').digest('hex');}
export type ExpectedRecoveryReadIdentity={database:string;systemIdentifier:string;role:string};
export type ObservedAccessEvidence={snapshot:AccessSnapshot;artifactDigest:string;migrationDigest:string;quiescent:boolean};
function equalDigest(a:string,b:string){
    return /^[a-f0-9]{64}$/.test(a)&&/^[a-f0-9]{64}$/.test(b)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}
/** Minimal read-only observer. Raw credentials/addresses never returned,
 * logged or written to the registry. It does not decrypt customs tokens or
 * read declaration contents. HMAC key belongs only to independent operator.
 * NOT a complete authority decision: provider fences, writes and exact deployment
 * still must be proven, and evidence is valid only for that observed instant. */
export async function collectRecoveryAccessEvidence(db:Pick<PrismaClient,'$transaction'>,key:Buffer,expected?:ExpectedRecoveryReadIdentity):Promise<ObservedAccessEvidence|null>{
    if(!Buffer.isBuffer(key)||key.length<32||expected&&(!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/.test(expected.database)||
        !/^[0-9]{1,20}$/.test(expected.systemIdentifier)||!/^[a-z][a-z0-9_]{2,62}$/.test(expected.role)))return null;
    try{return await db.$transaction(async tx=>{
        // Prove a read-only transaction even if fixture/operator privileges
        // are accidentally broader. Exact provider/role binding is separate.
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        if(expected){
            const [actual]=await tx.$queryRaw<Array<{database:string;cluster:string;role:string;readOnly:boolean;ordinary:boolean}>>`
                SELECT current_database() AS database,(SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS cluster,
                    current_user::text AS role,current_setting('transaction_read_only')='on' AS "readOnly",
                    NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
                    AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid) AS ordinary
                FROM pg_roles r WHERE r.rolname=current_user`;
            if(!actual||actual.database!==expected.database||actual.cluster!==expected.systemIdentifier||
                actual.role!==expected.role||actual.readOnly!==true||actual.ordinary!==true)return null;
        }
        const accounts=await tx.user.findMany({orderBy:{id:'asc'},select:{id:true,email:true,passwordHash:true,sessionVersion:true,role:true,recoveryLockedAt:true,companyId:true,activeCompanyId:true}});
        const companies=await tx.company.findMany({orderBy:{id:'asc'},select:{id:true,edrpou:true,isActive:true,recoveryLockedAt:true,deletedAt:true,customsToken:true,syncSettings:true}});
        const memberships=await tx.userCompany.findMany({orderBy:[{userId:'asc'},{companyId:'asc'}],select:{userId:true,companyId:true,role:true,isActive:true}});
        const google=await tx.googleIdentity.findMany({orderBy:{userId:'asc'},select:{userId:true,subject:true,canRecoverByEmail:true}});
        const resets=await tx.passwordReset.findMany({orderBy:{userId:'asc'},select:{userId:true,tokenDigest:true,credentialDigest:true,destination:true,expiresAt:true,consumedAt:true}});
        const invites=await tx.companyInvitation.findMany({orderBy:{id:'asc'},select:{id:true,companyId:true,email:true,role:true,token:true,targetUserId:true,invitedBy:true,
            status:true,expiresAt:true,acceptedAt:true,requiresEmailConfirmation:true,emailCodeHash:true,emailCodeExpiresAt:true,emailCodeAttempts:true,emailCodeSends:true,registrationVerifiedUserId:true}});
        const registrations=await tx.registrationChallenge.findMany({orderBy:{id:'asc'},select:{id:true,email:true,invitationId:true,codeDigest:true,expiresAt:true,lastSentAt:true,attempts:true,sends:true}});
        const mailBudget=await tx.registrationMailBudget.findMany({orderBy:{windowKey:'asc'},select:{windowKey:true,count:true,expiresAt:true}});
        const migrations=await tx.$queryRaw<Array<{migration_name:string;checksum:string;finished:boolean;rolled_back:boolean}>>`
            SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS rolled_back
            FROM "_prisma_migrations" ORDER BY migration_name,checksum`;
        if(!migrations.length||migrations.some(m=>!m.finished&&!m.rolled_back)||new Set(accounts.map(a=>a.id)).size!==accounts.length||
            accounts.some(a=>!validId.test(a.id)||!accountRoles.has(a.role)||!Number.isSafeInteger(a.sessionVersion)||a.sessionVersion<0)||
            companies.some(c=>!validId.test(c.id))||memberships.some(m=>!memberRoles.has(m.role)))return null;
        const companyMap=new Map(companies.map(c=>[c.id,c])),accountSet=new Set(accounts.map(a=>a.id)),enabledAccounts=new Set(accounts.filter(a=>a.recoveryLockedAt===null).map(a=>a.id)),googleMap=new Map(google.map(g=>[g.userId,g]));
        if(memberships.some(m=>!companyMap.has(m.companyId)||!accountSet.has(m.userId))||google.some(g=>!accountSet.has(g.userId)))return null;
        const snapshot:AccessSnapshot={
            accounts:accounts.map(a=>({subject:a.id,enabled:a.recoveryLockedAt===null,sessionVersion:a.sessionVersion,
                credentialEpoch:Number.parseInt(digest(key,'credential-v1',{passwordHash:a.passwordHash,google:googleMap.get(a.id)??null,email:a.email}).slice(0,12),16),
                administrator:a.role==='ADMIN'})),
            grants:memberships.filter(m=>m.isActive&&enabledAccounts.has(m.userId)&&companyMap.get(m.companyId)?.isActive&&companyMap.get(m.companyId)?.deletedAt===null&&companyMap.get(m.companyId)?.recoveryLockedAt===null)
                .map(m=>({subject:m.userId,company:m.companyId,role:m.role as 'OWNER'|'MEMBER'|'VIEWER'})),
        };
        const now=new Date();
        const [sync,restore,locks]=await Promise.all([
            tx.syncJob.count({where:{status:'processing'}}),
            tx.declarationRestoreJob.count({where:{status:{in:['queued','running']}}}),
            tx.operationLock.count({where:{expiresAt:{gt:now}}}),
        ]);
        return {snapshot,artifactDigest:digest(key,'mrnode-access-artifacts-v1',{accounts,companies,memberships,google,resets,invites,registrations,mailBudget}),
            migrationDigest:digest(key,'mrnode-migrations-v1',migrations),quiescent:sync===0&&restore===0&&locks===0};
    },{isolationLevel:'RepeatableRead',timeout:15000});}catch{return null;}
}
export function compareObservedRecoveryEvidence(source:ObservedAccessEvidence|null,target:ObservedAccessEvidence|null):boolean{
    return !!source&&!!target&&source.quiescent&&target.quiescent&&equalDigest(source.artifactDigest,target.artifactDigest)&&
        equalDigest(source.migrationDigest,target.migrationDigest)&&JSON.stringify(canonical(source.snapshot))===JSON.stringify(canonical(target.snapshot));
}
