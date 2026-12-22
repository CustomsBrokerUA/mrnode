// @vitest-environment node
import {randomUUID,randomBytes,generateKeyPairSync,sign,createHash} from 'node:crypto';
import bcrypt from 'bcryptjs';
import {execFile} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {promisify} from 'node:util';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {PostgresOfflineOwnerRecovery,ownerRecoveryBytes,ownerRecoveryIssueBytes,ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
import {PostgresEmergencyQuarantine} from './emergency-quarantine-registry';
import {createEmergencyQuarantineWorkflow} from './emergency-quarantine-workflow';
import {quarantineEmergencyTarget,type EmergencyTargetProof} from './emergency-quarantine-target';
import {createOfflineOwnerGateway} from './offline-owner-gateway';
import {PostgresRestoreRequests,type RestoreReservation} from './restore-request';
import {PostgresEmergencyReapproval} from './emergency-reapproval-registry';
import {emergencyReapprovalBytes,reapprovalDigest,reapprovalCommitment,reapprovalEvidenceBytes,type EmergencyReapprovalDecision,type IndependentReapprovalEvidence} from './emergency-reapproval-policy';
import {applyEmergencyReapproval} from './emergency-reapproval-target';
import {createEmergencyReapprovalWorkflow} from './emergency-reapproval-workflow';
import {inspectEmergencyLaunchReadiness} from './emergency-launch-readiness';
import {PostgresEmergencyReleaseAdmission,createEmergencyReleaseAdmissionWorkflow,emergencyReleaseBytes,emergencyReleaseDigest,emergencyProviderReleaseBytes,type EmergencyReleaseManifest,type EmergencyProviderReleaseEvidence} from './emergency-release-admission';
import {GOOGLE_ADMIN_EMAIL} from '../google-auth-policy';
import {requestOfflineQuarantine} from '../../../scripts/mrnode-offline-owner.mjs';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const exe=promisify(execFile);
const url=(port:number,role:string,db:string)=>`postgresql://${role}:fixture-local-only@127.0.0.1:${port}/${db}?sslmode=disable&connection_limit=1&connect_timeout=2`;
const client=(port:number,role:string,db:string)=>new PrismaClient({datasources:{db:{url:url(port,role,db)}}});
it.runIf(enabled)('signed emergency quarantine of separate restored data denies even a reopened old runtime role, preserves declarations and does not register or activate',async()=>{
    const control=client(38531,'qaprovision','qa_control'),controlOp=client(38531,'qa_emergency_operator','qa_control'),offline=client(38531,'qa_offline_owner','qa_control'),ordinary=client(38531,'qa_restore_request','qa_control'),reapprovalOp=client(38531,'qa_emergency_reapproval','qa_control'),releaseOp=client(38531,'qa_emergency_release','qa_control');
    const other=client(38533,'qaprovision','postgres'),source=client(38532,'qaprovision','qa_physical');
    const restoreId=randomUUID(),suffix=restoreId.replace(/-/g,'').slice(0,16),targetDatabase='mrnode_restore_'+suffix,restoreRole='mrnode_restore_role_'+suffix,runtimeRole='qa_runtime_'+suffix;
    const target=client(38533,'qaprovision',targetDatabase),installationId=randomUUID(),receiptId=randomUUID(),keys=generateKeyPairSync('ed25519'),ownerId='fixture-owner',fingerprint=ownerRecoveryKeyFingerprint(keys.publicKey);
    const catalog={revision:0,activeDatabaseId:'source',entries:[{id:'source',label:'Fictional source',state:'active',revision:0,managed:true,retentionHold:false}]};
    const reservation:RestoreReservation={installationId,restoreId,receiptId,catalogRevision:0,sourceEntryId:'source',targetEntryId:'restore-'+restoreId,ciphertextSha256:'a'.repeat(64),targetDatabase,targetRole:restoreRole};
    let reopened:PrismaClient|undefined,keyRoot:string|undefined;
    try{
        await source.$executeRaw`CREATE TABLE IF NOT EXISTS qa_quarantine_source_probe(id text PRIMARY KEY)`;
        await source.$executeRaw`INSERT INTO qa_quarantine_source_probe(id) VALUES(${restoreId})`;
        const [oldPhysical]=await source.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text AS id FROM pg_control_system()`;
        await other.$executeRawUnsafe(`CREATE ROLE "${restoreRole}" NOLOGIN`);
        await other.$executeRawUnsafe(`CREATE ROLE "${runtimeRole}" NOLOGIN PASSWORD 'fixture-local-only'`);
        // A real separately restored DB may initially belong to the temporary
        // restore role. Quarantine moves ownership to the exact operator.
        await other.$executeRawUnsafe(`CREATE DATABASE "${targetDatabase}" OWNER "${restoreRole}"`);
        await exe(process.execPath,['node_modules/prisma/build/index.js','migrate','deploy'],{env:{NODE_ENV:'test',PATH:process.env.PATH,HOME:process.env.HOME,DATABASE_URL:url(38533,'qaprovision',targetDatabase)},timeout:25000,maxBuffer:1024*1024});
        await target.$executeRawUnsafe(`GRANT CONNECT ON DATABASE "${targetDatabase}" TO "${runtimeRole}"`);
        await target.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${runtimeRole}"`);
        await target.$executeRawUnsafe(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO "${runtimeRole}"`);
        const [targetPhysical]=await target.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text AS id FROM pg_control_system()`;
        expect(targetPhysical.id).not.toBe(oldPhysical.id);
        const u=await target.user.create({data:{id:'old-owner',email:'old-owner@example.invalid',role:'ADMIN',passwordHash:'fictional-password-hash',sessionVersion:12}});
        const currentOperator=await target.user.create({data:{id:ownerId,email:GOOGLE_ADMIN_EMAIL,role:'ADMIN',passwordHash:'fictional-operator',sessionVersion:20}});
        const v=await target.user.create({data:{id:'revoked-owner',email:'revoked@example.invalid',role:'MANAGER',passwordHash:'fictional-other',sessionVersion:2}});
        const c=await target.company.create({data:{id:'fictional-company',name:'Fictional company',edrpou:'12345678',customsToken:'fictional-encrypted-token'}});
        const unrelated=await target.company.create({data:{id:'unrelated-company',name:'Unrelated fictional company',edrpou:'87654321'}});
        await target.user.update({where:{id:u.id},data:{companyId:c.id,activeCompanyId:c.id}});
        await target.userCompany.createMany({data:[{userId:u.id,companyId:c.id,role:'OWNER',isActive:true},{userId:v.id,companyId:c.id,role:'VIEWER',isActive:false},{userId:u.id,companyId:unrelated.id,role:'OWNER',isActive:true}]});
        const d=await target.declaration.create({data:{id:'fictional-md',companyId:c.id,mrn:'SYNTHETIC-001',xmlData:'fictional declaration payload'}});
        await target.declarationComment.create({data:{id:'fictional-comment',declarationId:d.id,userId:u.id,text:'fictional private comment'}});
        await target.googleIdentity.create({data:{subject:'old-google',userId:u.id,canRecoverByEmail:true}});
        await target.passwordReset.create({data:{userId:u.id,tokenDigest:'old-reset-digest',credentialDigest:'old-credential',destination:'old-owner@example.invalid',expiresAt:new Date(Date.now()+60000)}});
        await target.registrationChallenge.create({data:{email:'old-invite@example.invalid',codeDigest:'old-registration',expiresAt:new Date(Date.now()+60000),lastSentAt:new Date()}});
        await target.companyInvitation.create({data:{companyId:c.id,email:'invite@example.invalid',token:'old-invite-token',invitedBy:u.id,status:'PENDING',expiresAt:new Date(Date.now()+60000),emailCodeHash:'old-invite-code',registrationVerifiedUserId:v.id}});
        await target.backgroundSyncState.create({data:{companyId:c.id,credentialVersion:'old',lastSeenAt:new Date(),nextRunAt:new Date(),nextListAt:new Date()}});
        await target.syncJob.create({data:{companyId:c.id,status:'processing',dateFrom:new Date(),dateTo:new Date()}});
        await target.declarationRestoreJob.create({data:{companyId:c.id,deletionId:'fictional-deletion',requestedBy:u.id,status:'queued'}});
        await target.operationLock.create({data:{scopeKey:'fictional-lock',operation:'sync',companyId:c.id,userId:u.id,expiresAt:new Date(Date.now()+60000)}});
        await control.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${installationId}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        await control.$executeRaw`INSERT INTO mrnode_control.owner_recovery_identity(installation_id,owner_id,key_fingerprint,public_key,generation)
            VALUES(${installationId}::uuid,${ownerId},${fingerprint},${keys.publicKey.export({type:'spki',format:'pem'}).toString()},1)`;
        await control.$executeRaw`INSERT INTO mrnode_control.restore_upload_ticket(ticket_digest,installation_id,receipt_id,owner_id,session_version,catalog_revision,claimed_at,verified_at,ciphertext_sha256,archive_bytes)
            VALUES(${'7'.repeat(64)},${installationId}::uuid,${receiptId}::uuid,${'offline:'+fingerprint},1,0,clock_timestamp(),clock_timestamp(),${reservation.ciphertextSha256},100)`;
        await control.$executeRaw`INSERT INTO mrnode_control.restore_request(restore_id,receipt_id,installation_id,catalog_revision,source_entry_id,target_entry_id,owner_id,session_version,ciphertext_sha256,provision_started_at,target_resource,target_database,plan_expires_at,plan_issued_at)
            VALUES(${restoreId}::uuid,${receiptId}::uuid,${installationId}::uuid,0,'source',${reservation.targetEntryId},${'offline:'+fingerprint},1,${reservation.ciphertextSha256},clock_timestamp(),'isolated-target-resource',${targetDatabase},clock_timestamp()+interval '5 minutes',clock_timestamp())`;
        const auth=new PostgresOfflineOwnerRecovery(offline,installationId,ownerId),registry=new PostgresEmergencyQuarantine(controlOp,installationId);
        const physical:EmergencyTargetProof={sourceResource:'unavailable-fixture-source-resource',targetResource:'isolated-target-resource',database:targetDatabase,systemIdentifier:targetPhysical.id,operatorRole:'qaprovision',runtimeRole,restoreRole,sourceUnavailable:true,separatePhysical:true,integrityVerified:true,schemaCompatible:true,restoreRoleClosed:true,runtimeRoleClosed:true,workersStopped:true};
        // Real PG negative checks on the separate fixture before claiming. No
        // mutation if physical identity differs, or either application role is open.
        const syntheticClaim={...reservation,claimId:randomUUID(),challengeId:randomUUID(),targetResource:physical.targetResource,keyGeneration:1,ownerFingerprint:fingerprint,restoreRole};
        const {targetRole:_,...badClaim}=syntheticClaim;
        const signaled=new AbortController().signal;
        expect(await quarantineEmergencyTarget({db:target,claim:badClaim,signal:signaled,proveTarget:async()=>({...physical,systemIdentifier:oldPhysical.id})})).toBeNull();
        await other.$executeRawUnsafe(`ALTER ROLE "${runtimeRole}" LOGIN`);
        expect(await quarantineEmergencyTarget({db:target,claim:badClaim,signal:signaled,proveTarget:async()=>physical})).toBeNull();
        await other.$executeRawUnsafe(`ALTER ROLE "${runtimeRole}" NOLOGIN`);
        expect(await target.user.count({where:{passwordHash:{not:null}}})).toBe(3);
        const effect=vi.fn(async (claim,signal)=>quarantineEmergencyTarget({db:target,claim,signal,proveTarget:async()=>physical}));
        const workflow=createEmergencyQuarantineWorkflow({registry,quarantine:effect});
        const handler=createOfflineOwnerGateway({auth,registry:new PostgresControlRegistry(offline,installationId),quarantineIsolated:workflow,emergencyStatus:()=>registry.status()});
        const http=(path:string,body:unknown)=>handler(new Request('https://operator.fixture.invalid/internal/mrnode/offline-owner/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));
        const request={installationId,purpose:'quarantine-isolated' as const,receiptId,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
        const issued=await http('challenge',{request,signature:sign(null,ownerRecoveryIssueBytes(request),keys.privateKey).toString('base64')});expect(issued.status).toBe(200);
        const challenge=await issued.json(),proof={challenge,signature:sign(null,ownerRecoveryBytes(challenge),keys.privateKey).toString('base64')};
        expect(await registry.claim(challenge)).toBeNull(); // not consumed
        const wrong=generateKeyPairSync('ed25519');
        expect((await http('authorize',{challenge,signature:sign(null,ownerRecoveryBytes(challenge),wrong.privateKey).toString('base64')})).status).toBe(403);
        expect(effect).not.toHaveBeenCalled();expect(await target.user.count({where:{passwordHash:{not:null}}})).toBe(3);
        keyRoot=await mkdtemp(join(tmpdir(),'mrnode-quarantine-key-'));const privatePath=join(keyRoot,'owner.pem');
        await writeFile(privatePath,keys.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});
        const result=await requestOfflineQuarantine({privatePath,operatorOrigin:'https://operator.fixture.invalid',installationId,receiptId,
            fetchImpl:(url,init)=>handler(new Request(url,init))});
        expect(result).toEqual({status:'quarantined',requiresReapproval:true,activeConnectionChanged:false});
        expect((await http('authorize',proof)).status).toBe(503); // consumed but existing claim prevents another effect
        expect((await http('authorize',proof)).status).toBe(403);expect(effect).toHaveBeenCalledOnce();expect(await registry.claim(challenge)).toBeNull();
        const owner=await target.user.findUniqueOrThrow({where:{id:u.id}});expect(owner).toMatchObject({passwordHash:null,sessionVersion:13,role:'BROKER',companyId:null,activeCompanyId:null});
        expect(owner.recoveryLockedAt).toBeInstanceOf(Date);
        expect(await target.user.count({where:{recoveryLockedAt:{not:null}}})).toBe(3);
        expect(await target.company.count({where:{recoveryLockedAt:{not:null}}})).toBe(2);
        await expect(target.user.update({where:{id:u.id},data:{passwordHash:'ordinary-reset'}})).rejects.toThrow();
        await expect(target.company.update({where:{id:c.id},data:{isActive:true}})).rejects.toThrow();
        await expect(target.userCompany.updateMany({where:{userId:u.id},data:{isActive:true}})).rejects.toThrow();
        expect(await target.userCompany.count({where:{isActive:true}})).toBe(0);expect(await target.company.count({where:{isActive:true}})).toBe(0);
        expect((await target.company.findUniqueOrThrow({where:{id:c.id}})).customsToken).toBeNull();
        expect(await target.googleIdentity.count()).toBe(0);expect(await target.passwordReset.count()).toBe(0);expect(await target.registrationChallenge.count()).toBe(0);
        expect(await target.companyInvitation.count({where:{status:'PENDING'}})).toBe(0);expect(await target.syncJob.count({where:{status:'processing'}})).toBe(0);expect(await target.declarationRestoreJob.count({where:{status:{in:['queued','running']}}})).toBe(0);
        expect((await target.declaration.findUniqueOrThrow({where:{id:d.id}})).xmlData).toBe('fictional declaration payload');
        expect((await target.declarationComment.findUniqueOrThrow({where:{id:'fictional-comment'}})).text).toBe('fictional private comment');
        expect(await source.$queryRaw`SELECT id FROM qa_quarantine_source_probe WHERE id=${restoreId}`).toEqual([{id:restoreId}]);
        const [record]=await control.$queryRaw<Array<{emergency_evidence:unknown;verified:boolean;completed:boolean}>>`SELECT emergency_evidence,emergency_verified_at IS NOT NULL AS verified,completed_at IS NOT NULL AS completed FROM mrnode_control.restore_request WHERE restore_id=${restoreId}::uuid`;
        expect(record).toMatchObject({verified:true,completed:false,emergency_evidence:{requiresReapproval:true,records:{accounts:3,companies:2,memberships:3,declarations:1,comments:1}}});
        expect(JSON.stringify(record)).not.toMatch(/fictional declaration|fictional private|fictional-password|old-owner@example/);
        const normal=new PostgresRestoreRequests(ordinary,installationId);
        expect(await normal.pendingTarget(reservation)).toBeNull();
        // Even artificially supplied matching authority may not turn an emergency
        // claim into an ordinary ready candidate. Only separate reapproval can.
        const snapshot={accounts:[],grants:[]};
        await control.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot) VALUES(${installationId}::uuid,1,true,'mrnode-recovery-access-v1',63,${JSON.stringify(snapshot)}::jsonb)`;
        expect(await normal.registerVerifiedCandidate({reservation,label:'Blocked',observation:{restoreId,targetResource:physical.targetResource,targetDatabase,ciphertextSha256:reservation.ciphertextSha256,checkedAtMs:Date.now(),separatePhysical:true,integrityVerified:true,schemaCompatible:true,restoreRoleClosed:true,runtimeLoginClosed:true,backgroundSyncDisabled:true,authorizationEpoch:1,candidateSnapshot:snapshot}})).toBeNull();
        expect((await new PostgresControlRegistry(offline,installationId).read())?.catalog).toEqual(catalog);
        const inspect={installationId,purpose:'inspect' as const,receiptId:null,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
        const inspectIssued=await http('challenge',{request:inspect,signature:sign(null,ownerRecoveryIssueBytes(inspect),keys.privateKey).toString('base64')});
        const inspectChallenge=await inspectIssued.json();const inspected=await http('authorize',{challenge:inspectChallenge,signature:sign(null,ownerRecoveryBytes(inspectChallenge),keys.privateKey).toString('base64')});
        expect(await inspected.json()).toMatchObject({activeDatabaseId:'source',emergencyRecovery:{restoreId,receiptId,state:'awaiting-reapproval',activeConnectionChanged:false}});
        // Independent explicit account decision, then separate scope-specific grant.
        // Identity/authority proof verifier is a synthetic test double only; no
        // external identity service or real client is contacted by this fixture.
        const [qr]=await control.$queryRaw<Array<{claim_id:string;digest:string}>>`SELECT emergency_claim_id::text AS claim_id,emergency_evidence->>'identityDigest' AS digest
            FROM mrnode_control.restore_request WHERE restore_id=${restoreId}::uuid`;
        const verifier=generateKeyPairSync('ed25519');
        const reapproval=new PostgresEmergencyReapproval(reapprovalOp,installationId,verifier.publicKey);
        const base={installationId,restoreId,receiptId,claimId:qr.claim_id,catalogRevision:0,keyGeneration:1,quarantineDigest:qr.digest,accountId:u.id};
        const fresh=(kind:string)=>({decisionId:randomUUID(),requestedAt:Date.now()-10,expiresAt:Date.now()+100000,evidenceDigest:createHash('sha256').update(kind+randomUUID()).digest('hex')});
        const email='fresh-confirmed@example.invalid',passwordHash=await bcrypt.hash('fresh-fictional-password',10);
        const scope=fresh('account'),account:EmergencyReapprovalDecision={...base,...scope,kind:'account',emailCommitment:reapprovalCommitment(scope.decisionId,'email',email),
            credentialCommitment:reapprovalCommitment(scope.decisionId,'fresh-credential',passwordHash)};
        const grant:EmergencyReapprovalDecision={...base,...fresh('company'),kind:'company-access',companyId:c.id,role:'OWNER',accountApprovalId:account.decisionId};
        const signed=(decision:EmergencyReapprovalDecision)=>sign(null,emergencyReapprovalBytes(decision),keys.privateKey).toString('base64');
        const observed=(decision:EmergencyReapprovalDecision):IndependentReapprovalEvidence=>({decisionId:decision.decisionId,decisionDigest:reapprovalDigest(decision),evidenceDigest:decision.evidenceDigest,
            currentIdentityVerified:true,companyAuthorityVerified:decision.kind==='company-access',checkedAtMs:Date.now()});
        const attest=(decision:EmergencyReapprovalDecision,override:Partial<IndependentReapprovalEvidence>={})=>{
            const evidence={...observed(decision),...override};
            return {evidence,signature:sign(null,reapprovalEvidenceBytes(evidence),verifier.privateKey).toString('base64')};
        };
        expect(await reapproval.claim(grant,signed(grant),attest(grant))).toBeNull(); // identity not yet reapproved
        expect(await reapproval.claim(account,signed(account),attest(account,{evidenceDigest:'0'.repeat(64)}))).toBeNull();
        expect(await reapproval.claim(account,sign(null,emergencyReapprovalBytes(account),wrong.privateKey).toString('base64'),attest(account))).toBeNull();
        expect(await reapproval.claim({...account,accountId:v.id},signed(account),attest({...account,accountId:v.id}))).toBeNull();
        const forged=attest(account);forged.signature=sign(null,reapprovalEvidenceBytes(forged.evidence),keys.privateKey).toString('base64');
        expect(await reapproval.claim(account,signed(account),forged)).toBeNull();
        const sameKeyRegistry=new PostgresEmergencyReapproval(reapprovalOp,installationId,keys.publicKey);
        expect(await sameKeyRegistry.claim(account,signed(account),forged)).toBeNull();
        const apply=vi.fn((claim,material,signal)=>applyEmergencyReapproval({db:target,claim,signal,freshAccount:material,proveTarget:async()=>physical,evidencePublicKey:verifier.publicKey,verifyCurrentEvidence:async d=>attest(d)}));
        const reapprove=createEmergencyReapprovalWorkflow({registry:reapproval,verifyCurrentEvidence:async d=>attest(d),apply});
        expect(await reapprove(account,signed(account),{email,passwordHash},signaled)).toEqual({status:'reapproved',decisionId:account.decisionId,activeConnectionChanged:false,requiresSecretRotation:true});
        expect(await reapprove(account,signed(account),{email,passwordHash},signaled)).toBeNull();
        expect(apply).toHaveBeenCalledTimes(1);
        const restoredAccount=await target.user.findUniqueOrThrow({where:{id:u.id}});
        expect(restoredAccount).toMatchObject({email,passwordHash,recoveryLockedAt:null,role:'BROKER',sessionVersion:14});
        expect(await target.userCompany.count({where:{isActive:true}})).toBe(0); // new login alone grants no company
        expect((await target.user.findUniqueOrThrow({where:{id:v.id}})).recoveryLockedAt).toBeInstanceOf(Date);
        const wrongCompany={...grant,companyId:unrelated.id};
        expect(await reapproval.claim(wrongCompany,signed(grant),attest(wrongCompany))).toBeNull();
        expect(await reapproval.claim(grant,signed(grant),attest(grant,{companyAuthorityVerified:false}))).toBeNull();
        expect(await reapprove(grant,signed(grant),undefined,signaled)).toEqual({status:'reapproved',decisionId:grant.decisionId,activeConnectionChanged:false,requiresSecretRotation:true});
        expect(await target.userCompany.findMany({where:{isActive:true},select:{userId:true,companyId:true,role:true}})).toEqual([{userId:u.id,companyId:c.id,role:'OWNER'}]);
        expect((await target.company.findUniqueOrThrow({where:{id:unrelated.id}})).recoveryLockedAt).toBeInstanceOf(Date);
        expect((await target.company.findUniqueOrThrow({where:{id:c.id}}))).toMatchObject({recoveryLockedAt:null,customsToken:null,isActive:true});
        expect(await target.declaration.count()).toBe(1);expect(await target.declarationComment.count()).toBe(1);
        expect(await target.backgroundSyncState.count({where:{pausedAt:null}})).toBe(0);
        expect(await reapprove(grant,signed(grant),undefined,signaled)).toBeNull();
        const ledger=await control.$queryRaw<Array<{decision:unknown;verified_at:Date}>>`SELECT decision,verified_at FROM mrnode_control.emergency_reapproval WHERE restore_id=${restoreId}::uuid`;
        expect(ledger).toHaveLength(2);expect(ledger.every(x=>!!x.verified_at)).toBe(true);
        expect(JSON.stringify(ledger)).not.toContain(email);expect(JSON.stringify(ledger)).not.toContain(passwordHash);
        expect((await new PostgresControlRegistry(offline,installationId).read())?.catalog).toEqual(catalog);
        const readiness=()=>inspectEmergencyLaunchReadiness({db:target,readIndependentApprovals:()=>reapproval.verifiedSnapshot(restoreId,qr.claim_id),
            proveTarget:async()=>physical,signal:signaled});
        expect(await readiness()).toBeNull(); // registered operator has not yet independently re-enrolled
        const ownerScope=fresh('system-owner'),ownerPassword=await bcrypt.hash('fictional-new-system-owner-password',10);
        const admin:EmergencyReapprovalDecision={...base,...ownerScope,kind:'owner-account',accountId:currentOperator.id,
            emailCommitment:reapprovalCommitment(ownerScope.decisionId,'email',GOOGLE_ADMIN_EMAIL),
            credentialCommitment:reapprovalCommitment(ownerScope.decisionId,'fresh-credential',ownerPassword)};
        expect(await reapproval.claim({...admin,kind:'account'},signed({...admin,kind:'account'}),attest({...admin,kind:'account'}))).toBeNull();
        expect(await reapprove(admin,signed(admin),{email:GOOGLE_ADMIN_EMAIL,passwordHash:ownerPassword},signaled)).toMatchObject({status:'reapproved',activeConnectionChanged:false});
        const ready=await readiness();expect(ready).toMatchObject({approvedAccounts:2,lockedAccounts:1,approvedMemberships:1,declarations:1,comments:1,
            readyForSeparateReleaseAuthorization:true,runtimeStillClosed:true,requiresSourceFenceAndSecretRotation:true});
        // Privileged fixture-only tampering must be detected even if a later
        // operator accidentally bypasses the normal reapproval path.
        await target.user.update({where:{id:u.id},data:{email:'unexpected@example.invalid'}});
        expect(await readiness()).toBeNull();
        await target.user.update({where:{id:u.id},data:{email}});
        await target.userCompany.update({where:{userId_companyId:{userId:u.id,companyId:c.id}},data:{role:'VIEWER'}});
        expect(await readiness()).toBeNull();
        await target.userCompany.update({where:{userId_companyId:{userId:u.id,companyId:c.id}},data:{role:'OWNER'}});
        await target.company.update({where:{id:c.id},data:{customsToken:'fictional-unapproved-token'}});
        expect(await readiness()).toBeNull();
        await target.company.update({where:{id:c.id},data:{customsToken:null}});
        expect(await readiness()).toMatchObject({approvalDigest:ready?.approvalDigest,runtimeStillClosed:true});
        // Emergency activation is different from ordinary healthy-source
        // switching. Reserve only after a signed source fence, new backup proof,
        // prepared secret version and exact verified reapproval set. Provider
        // observations here are deliberately fixture-signed, not real hosting.
        const provider=generateKeyPairSync('ed25519'),release=new PostgresEmergencyReleaseAdmission(releaseOp,installationId,provider.publicKey);
        const manifest:EmergencyReleaseManifest={installationId,releaseId:randomUUID(),restoreId,claimId:qr.claim_id,receiptId,catalogRevision:0,keyGeneration:1,
            approvalDigest:ready!.approvalDigest,quarantineDigest:qr.digest,sourceEntryId:'source',targetEntryId:reservation.targetEntryId,sourceResource:physical.sourceResource,targetResource:physical.targetResource,
            sourceFenceDigest:'1'.repeat(64),newBackupDigest:'2'.repeat(64),oldAuthSecretFingerprint:'3'.repeat(64),newAuthSecretFingerprint:'4'.repeat(64),
            requestedAt:Date.now()-10,expiresAt:Date.now()+110000};
        const releaseSign=(m:EmergencyReleaseManifest)=>sign(null,emergencyReleaseBytes(m),keys.privateKey).toString('base64');
        const providerSign=(m:EmergencyReleaseManifest,extra:Partial<EmergencyProviderReleaseEvidence>={})=>{
            const evidence:EmergencyProviderReleaseEvidence={releaseDigest:emergencyReleaseDigest(m),sourceResource:m.sourceResource,targetResource:m.targetResource,sourceFenceDigest:m.sourceFenceDigest,
                sourceFenceKind:'provider-roles-and-traffic-fenced',oldSourceWritesImpossible:true,newBackupDigest:m.newBackupDigest,separateBackupRestorable:true,
                oldAuthSecretFingerprint:m.oldAuthSecretFingerprint,newAuthSecretFingerprint:m.newAuthSecretFingerprint,freshSecretPrepared:true,targetNetworkClosed:true,workersStopped:true,checkedAtMs:Date.now(),...extra};
            return {evidence,signature:sign(null,emergencyProviderReleaseBytes(evidence),provider.privateKey).toString('base64')};
        };
        const admit=createEmergencyReleaseAdmissionWorkflow({registry:release,readIndependentApprovals:()=>reapproval.verifiedSnapshot(restoreId,qr.claim_id),inspectReadiness:readiness});
        const admitWith=(m:EmergencyReleaseManifest,attestation=providerSign(m),ownerSignature=releaseSign(m))=>admit({manifest:m,ownerSignature,providerEvidence:attestation,signal:signaled});
        expect(await admitWith({...manifest,newAuthSecretFingerprint:manifest.oldAuthSecretFingerprint})).toBeNull();
        expect(await admitWith({...manifest,approvalDigest:'5'.repeat(64)})).toBeNull();
        expect(await admitWith(manifest,providerSign(manifest,{sourceResource:'wrong-source'}))).toBeNull();
        expect(await admitWith(manifest,providerSign(manifest),'invalid-signature')).toBeNull();
        const tampered=providerSign(manifest);Object.assign(tampered.evidence,{oldSourceWritesImpossible:false});
        expect(await admitWith(manifest,tampered)).toBeNull();
        expect(await admitWith(manifest)).toMatchObject({releaseId:manifest.releaseId,state:'reserved',requiresHostedLaunch:true,activeConnectionChanged:false});
        expect(await admitWith(manifest)).toBeNull();
        const later={...grant,...fresh('late-unrelated-company'),companyId:unrelated.id};
        expect(await reapproval.claim(later,signed(later),attest(later))).toBeNull(); // frozen exact access set
        expect((await new PostgresControlRegistry(offline,installationId).read())?.catalog).toEqual(catalog);
        // Ordinary candidate registration is still forbidden.
        expect(await normal.pendingTarget(reservation)).toBeNull();
        // Test only: deliberately LOGIN-enable the exact synthetic runtime role.
        // CONNECT must still be denied by the separate database quarantine.
        await other.$executeRawUnsafe(`ALTER ROLE "${runtimeRole}" LOGIN`);
        reopened=client(38533,runtimeRole,targetDatabase);await expect(reopened.$queryRaw`SELECT 1`).rejects.toThrow();
        await other.$executeRawUnsafe(`ALTER ROLE "${runtimeRole}" NOLOGIN`);
    }finally{if(keyRoot)await rm(keyRoot,{recursive:true,force:true});await Promise.allSettled([control,controlOp,offline,ordinary,reapprovalOp,releaseOp,other,source,target,...(reopened?[reopened]:[])].map(x=>x.$disconnect()));}
},30000);
