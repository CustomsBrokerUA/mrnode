// @vitest-environment node
import {randomUUID,randomBytes,generateKeyPairSync,sign,createHash} from 'node:crypto';
import bcrypt from 'bcryptjs';
import {encode} from '@auth/core/jwt';
import {execFile,spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {createServer as createNetServer} from 'node:net';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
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
import {PostgresEmergencyOpenEvidence,emergencyOpenEvidenceBytes,type EmergencyOpenProviderEvidence} from './emergency-release-open-evidence';
import {executeSwitchStep} from './switch-operator';
import {createRecoveryLaunchGate} from './runtime-launch-gate';
import {createRecoveryTrafficGate} from './runtime-traffic-gate';
import {issueRuntimeLaunchPermit} from './runtime-release-authority';
import {issueRuntimeTrafficPermit} from './runtime-traffic-authority';
import {advanceSwitch} from './switch-state';
import {PostgresRuntimeBootstrap,createRenderBootstrapRequest,issueRuntimeBootstrap,verifyRuntimeBootstrap} from './runtime-bootstrap';
import {runtimeBindingForNonce} from './runtime-launch-gate';
import {requestOfflineQuarantine} from '../../../scripts/mrnode-offline-owner.mjs';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const exe=promisify(execFile);
const url=(port:number,role:string,db:string)=>`postgresql://${role}:fixture-local-only@127.0.0.1:${port}/${db}?sslmode=disable&connection_limit=1&connect_timeout=2`;
const client=(port:number,role:string,db:string)=>new PrismaClient({datasources:{db:{url:url(port,role,db)}}});
/** Disposable fixture archive: real pg_dump -> age -> decrypt -> pg_restore
 * into fourth physical PG cluster when client binaries are available. CI
 * requires this, local embedded server-only binary runs may skip explicitly.
 * Plain dump and decrypted archive are in process memory, never filesystem. */
async function realFixtureArchive(input:{role:string;database:string;backupDb:string;folder:string}):Promise<string|null>{
    const pgDump=process.env.MRNODE_TEST_PG_DUMP??'',pgRestore=process.env.MRNODE_TEST_PG_RESTORE??'',age='/usr/bin/age',keygen='/usr/bin/age-keygen';
    if(![pgDump,pgRestore,age,keygen].every(p=>p&&existsSync(p))){
        if(process.env.MRNODE_REQUIRE_PG_ARCHIVE_TEST==='1')throw new Error('Required synthetic archive tools missing');
        return null;
    }
    const binary=(file:string,args:string[],stdin:Buffer|undefined,env:NodeJS.ProcessEnv)=>new Promise<Buffer>((resolve,reject)=>{
        const proc=spawn(file,args,{env,stdio:['pipe','pipe','ignore'],shell:false}),chunks:Buffer[]=[];let size=0;
        const timer=setTimeout(()=>{proc.kill('SIGTERM');reject(Error('Synthetic archive step timeout'));},15000);
        proc.stdout.on('data',(b:Buffer)=>{size+=b.length;if(size>32*1024*1024){proc.kill('SIGTERM');reject(Error('Synthetic archive too large'));}else chunks.push(b);});
        proc.on('error',()=>{clearTimeout(timer);reject(Error('Synthetic archive tool unavailable'));});
        proc.on('close',code=>{clearTimeout(timer);if(code===0)resolve(Buffer.concat(chunks));else reject(Error('Synthetic archive step failed: '+file));});
        proc.stdin.on('error',()=>{});proc.stdin.end(stdin);
    });
    const basic={NODE_ENV:'test' as const,PATH:process.env.PATH,HOME:input.folder},pgEnv=(port:number,role:string,database:string)=>({...basic,
        PGHOST:'127.0.0.1',PGPORT:String(port),PGUSER:role,PGDATABASE:database,PGPASSWORD:'fixture-local-only',PGSSLMODE:'disable'});
    const key=join(input.folder,randomUUID()+'.agekey');
    await binary(keygen,['-o',key],undefined,basic);
    const recipient=(await binary(keygen,['-y',key],undefined,basic)).toString('utf8').trim();
    const dump=await binary(pgDump,['--format=custom','--no-owner','--no-privileges','--no-password','--lock-wait-timeout=5s','--exclude-schema=mrnode_recovery_quarantine'],undefined,pgEnv(38533,input.role,input.database));
    const encrypted=await binary(age,['--encrypt','--recipient',recipient],dump,basic);dump.fill(0);
    const decoded=await binary(age,['--decrypt','--identity',key],encrypted,basic);
    const admin=client(38535,'qaprovision','postgres');
    try{await admin.$executeRawUnsafe(`CREATE DATABASE "${input.backupDb}"`);}finally{await admin.$disconnect();}
    try{await binary(pgRestore,['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--no-password','--dbname',input.backupDb],decoded,pgEnv(38535,'qaprovision',input.backupDb));}finally{decoded.fill(0);}
    const copy=client(38535,'qaprovision',input.backupDb);
    try{
        expect(await copy.declaration.count()).toBe(2);expect(await copy.declarationComment.count()).toBe(1);
        expect(await copy.userCompany.count({where:{isActive:true}})).toBe(1);expect(await copy.user.count({where:{recoveryLockedAt:{not:null}}})).toBe(1);
        expect(await copy.company.count({where:{customsToken:{not:null}}})).toBe(0);
        const [schema]=await copy.$queryRaw<Array<{operator_schema:boolean}>>`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='mrnode_recovery_quarantine') AS operator_schema`;
        expect(schema.operator_schema).toBe(false);
        const [remote]=await copy.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text AS id FROM pg_control_system()`;
        const origin=client(38533,'qaprovision',input.database);
        try{const [source]=await origin.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text AS id FROM pg_control_system()`;expect(remote.id).not.toBe(source.id);}finally{await origin.$disconnect();}
        return createHash('sha256').update(encrypted).digest('hex');
    }finally{await copy.$disconnect();}
}
it.runIf(enabled)('quarantines, selectively reapproves, reserves and switches an isolated emergency copy through one-shot runtime and ingress permits',async()=>{
    const control=client(38531,'qaprovision','qa_control'),controlOp=client(38531,'qa_emergency_operator','qa_control'),offline=client(38531,'qa_offline_owner','qa_control'),ordinary=client(38531,'qa_restore_request','qa_control'),reapprovalOp=client(38531,'qa_emergency_reapproval','qa_control'),releaseOp=client(38531,'qa_emergency_release','qa_control'),switchOp=client(38531,'qa_switch','qa_control');
    const other=client(38533,'qaprovision','postgres'),source=client(38532,'qaprovision','qa_physical');
    const restoreId=randomUUID(),suffix=restoreId.replace(/-/g,'').slice(0,16),targetDatabase='mrnode_restore_'+suffix,restoreRole='mrnode_restore_role_'+suffix,runtimeRole='qa_runtime_'+suffix;
    const target=client(38533,'qaprovision',targetDatabase),installationId=randomUUID(),receiptId=randomUUID(),keys=generateKeyPairSync('ed25519'),ownerId='fixture-owner',fingerprint=ownerRecoveryKeyFingerprint(keys.publicKey);
    const catalog={revision:0,activeDatabaseId:'source',entries:[{id:'source',label:'Fictional source',state:'active',revision:0,managed:true,retentionHold:false}]};
    const reservation:RestoreReservation={installationId,restoreId,receiptId,catalogRevision:0,sourceEntryId:'source',targetEntryId:'restore-'+restoreId,ciphertextSha256:'a'.repeat(64),targetDatabase,targetRole:restoreRole};
    let reopened:PrismaClient|undefined,activeRuntime:PrismaClient|undefined,keyRoot:string|undefined,child:ChildProcess|undefined,trafficGate:ReturnType<typeof createRecoveryTrafficGate>|undefined;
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
        await target.$executeRawUnsafe(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO "${runtimeRole}"`);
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
        await target.declaration.create({data:{id:'unrelated-md',companyId:unrelated.id,mrn:'SYNTHETIC-002',xmlData:'fictional unrelated payload'}});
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
        expect(record).toMatchObject({verified:true,completed:false,emergency_evidence:{requiresReapproval:true,records:{accounts:3,companies:2,memberships:3,declarations:2,comments:1}}});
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
        expect(await target.declaration.count()).toBe(2);expect(await target.declarationComment.count()).toBe(1);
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
        const ready=await readiness();expect(ready).toMatchObject({approvedAccounts:2,lockedAccounts:1,approvedMemberships:1,declarations:2,comments:1,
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
        const verifiedBackupDigest=await realFixtureArchive({role:'qaprovision',database:targetDatabase,backupDb:'qa_backup_'+suffix,folder:keyRoot!});
        const oldAuthSecret=randomBytes(32).toString('base64url'),newAuthSecret=randomBytes(32).toString('base64url'),authFingerprint=(secret:string)=>createHash('sha256').update(secret).digest('hex');
        const manifest:EmergencyReleaseManifest={installationId,releaseId:randomUUID(),restoreId,claimId:qr.claim_id,receiptId,catalogRevision:0,keyGeneration:1,
            approvalDigest:ready!.approvalDigest,quarantineDigest:qr.digest,sourceEntryId:'source',targetEntryId:reservation.targetEntryId,sourceResource:physical.sourceResource,targetResource:physical.targetResource,
            sourceFenceDigest:'1'.repeat(64),newBackupDigest:verifiedBackupDigest??'2'.repeat(64),oldAuthSecretFingerprint:authFingerprint(oldAuthSecret),newAuthSecretFingerprint:authFingerprint(newAuthSecret),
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
        await reopened.$disconnect();reopened=undefined;
        // Full local emergency switching through the existing durable switch
        // worker, launch permit and separate ingress permit. Deployment and
        // provider observations are synthetic; PostgreSQL role/opening and
        // loopback ingress are real. No working service touched.
        const oldRuntimeRole='qa_lost_runtime_'+suffix;
        await source.$executeRawUnsafe(`CREATE ROLE "${oldRuntimeRole}" NOLOGIN`);
        const sourceFenced=async()=>{
            const [r]=await source.$queryRaw<Array<{closed:boolean;sessions:number}>>`SELECT NOT rolcanlogin AS closed,
                (SELECT count(*)::int FROM pg_stat_activity WHERE usename=${oldRuntimeRole}) AS sessions FROM pg_roles WHERE rolname=${oldRuntimeRole}`;
            return !!r?.closed&&r.sessions===0;
        };
        expect(await sourceFenced()).toBe(true);
        const switcher=new PostgresControlRegistry(switchOp,installationId),started=await switcher.startEmergencySwitch(manifest.releaseId);
        expect(started).toMatchObject({operationId:manifest.releaseId,state:{phase:'freeze',emergencyReleaseId:manifest.releaseId,expectedWorkerCount:0}});
        expect(await switcher.startEmergencySwitch(manifest.releaseId)).toBeNull();
        expect((await switcher.read())?.catalog.activeDatabaseId).toBe('source');
        expect(await switcher.recordObservation(manifest.releaseId,{revision:started!.state.revision,type:'writes-frozen',observedDatabaseId:'source',workerCount:0})).toBeNull();
        const [authorityAfter]=await control.$queryRaw<Array<{complete:boolean}>>`SELECT complete FROM mrnode_control.recovery_authority WHERE installation_id=${installationId}::uuid`;
        expect(authorityAfter.complete).toBe(false);
        const deployId='dep-synthetice123',serviceId='srv-emergencyfixture',artifact='1'.repeat(40),bootToken=randomBytes(32).toString('hex');
        const bootstrapRegistry=new PostgresRuntimeBootstrap(switchOp,installationId),runtimeUrl=url(38533,runtimeRole,targetDatabase);
        const bootEnv={NODE_ENV:'test' as const,RENDER:'true',RENDER_SERVICE_ID:serviceId,RENDER_INSTANCE_ID:'srv-emergencyfixture-newone',RENDER_GIT_COMMIT:artifact,MRNODE_RECOVERY_BOOTSTRAP_TOKEN:bootToken,DATABASE_URL:runtimeUrl,AUTH_SECRET:newAuthSecret};
        const correctRequest=createRenderBootstrapRequest(bootEnv,installationId,manifest.releaseId)!;
        let boot:Awaited<ReturnType<typeof issueRuntimeBootstrap>>=null;
        for(const phase of ['freeze','activate-target','verify-target'] as const){
            const state=(await switcher.read())?.operation?.state;expect(state?.phase).toBe(phase);
            expect(advanceSwitch(state!,{revision:state!.revision,type:'failure'})?.phase).toBe('needs-recovery');
            const result=await executeSwitchStep({registry:switcher,operationId:manifest.releaseId,revision:state!.revision,rollbackAuthorized:false,
                verifyBeforeOpen:async()=>null,perform:async claim=>{
                    if(phase==='activate-target'){
                        expect(await bootstrapRegistry.reserve({claimId:claim.claimId,operationId:claim.operationId,targetId:reservation.targetEntryId,token:bootToken,serviceId,artifact,priorInstances:['srv-emergencyfixture-oldone']})).toBe(true);
                        expect(await bootstrapRegistry.bindDeployment(claim.claimId,claim.operationId,deployId)).toBe(true);
                    }
                    if(phase==='verify-target'){
                        const bootPrivate=provider.privateKey.export({type:'pkcs8',format:'pem'}).toString();
                        const bootstrap=(request:typeof correctRequest)=>issueRuntimeBootstrap({registry:bootstrapRegistry,request,operatorPrivateKey:bootPrivate,
                            expectedDatabaseBinding:async(_id,nonce)=>runtimeBindingForNonce(nonce,runtimeUrl),observe:async pending=>({deploymentId:deployId,serviceId,artifact,
                                live:true,noCompetingDeployment:true,oldWritesClosed:await sourceFenced(),targetWritesClosed:true,workerCount:0,
                                instances:[{id:request.instanceId,ready:true,createdAtMs:pending.created_at.getTime()+1}]})});
                        const wrongRequest=createRenderBootstrapRequest({...bootEnv,AUTH_SECRET:oldAuthSecret},installationId,manifest.releaseId)!;
                        expect(await bootstrap(wrongRequest)).toBeNull();
                        boot=await bootstrap(correctRequest);expect(boot).toMatchObject({authSecretFingerprint:manifest.newAuthSecretFingerprint,deploymentId:deployId});
                        expect(verifyRuntimeBootstrap({result:boot!,request:correctRequest,operatorPublicKey:provider.publicKey})).toBe(true);
                        expect(await bootstrap(correctRequest)).toBeNull();
                    }
                    return {operationId:claim.operationId,claimId:claim.claimId,revision:claim.state.revision,phase:claim.state.phase,
                        outcome:phase==='freeze'?'frozen':phase==='activate-target'?'deployed':'verified',observedDatabaseId:phase==='freeze'?'source':reservation.targetEntryId,
                        deploymentId:phase==='freeze'?null:deployId,originalWritesClosed:await sourceFenced(),targetWritesClosed:true,workerCount:0};
                }});
            expect(result.status).toBe('advanced');
        }
        const openState=(await switcher.read())!.operation!.state;expect(openState.phase).toBe('open-target');
        expect(await bootstrapRegistry.readBound(correctRequest)).toMatchObject({authSecretFingerprint:manifest.newAuthSecretFingerprint,revision:openState.revision});
        expect(await switcher.verifyTargetAuthorizationAtOpen(manifest.releaseId,openState.revision)).toBe(false);
        expect(await switcher.claimSwitchStep(manifest.releaseId,openState.revision)).toBeNull();
        const observedDuringSwitch=()=>inspectEmergencyLaunchReadiness({db:target,readIndependentApprovals:()=>reapproval.verifiedSnapshot(restoreId,qr.claim_id,manifest.releaseId),
            proveTarget:async()=>physical,signal:signaled});
        const openReady=await observedDuringSwitch();expect(openReady).toMatchObject({approvalDigest:manifest.approvalDigest,runtimeStillClosed:true});
        const publisher=new PostgresEmergencyOpenEvidence(releaseOp,installationId,provider.publicKey);
        const openEvidence:EmergencyOpenProviderEvidence={installationId,releaseId:manifest.releaseId,restoreId,claimId:qr.claim_id,operationRevision:openState.revision,
            deploymentId:deployId,sourceResource:manifest.sourceResource,targetResource:manifest.targetResource,sourceFenceDigest:manifest.sourceFenceDigest,approvalDigest:manifest.approvalDigest,
            newAuthSecretFingerprint:authFingerprint(newAuthSecret),oldSourceWritesImpossible:true,targetPrivate:true,accessRechecked:true,actualSecretApplied:true,workersStopped:true,checkedAtMs:Date.now()};
        const openSig=(e:EmergencyOpenProviderEvidence)=>sign(null,emergencyOpenEvidenceBytes(e),provider.privateKey).toString('base64');
        const wrongSecret={...openEvidence,newAuthSecretFingerprint:manifest.oldAuthSecretFingerprint};
        expect(await publisher.publish({evidence:wrongSecret,signature:openSig(wrongSecret),readiness:openReady!})).toBe(false);
        expect(await publisher.publish({evidence:openEvidence,signature:openSig(openEvidence),readiness:openReady!})).toBe(true);
        expect(await switcher.verifyTargetAuthorizationAtOpen(manifest.releaseId,openState.revision)).toBe(true);
        const claimed=await switcher.claimSwitchStep(manifest.releaseId,openState.revision);expect(claimed).not.toBeNull();
        expect(await switcher.claimSwitchStep(manifest.releaseId,openState.revision)).toBeNull();
        const openClaim={...claimed!,operationId:manifest.releaseId};
        // Merely claiming OPEN cannot mark it completed.
        expect(await switcher.completeClaimedSwitchStep(manifest.releaseId,openClaim.claimId,{revision:openState.revision,type:'writes-enabled',observedDatabaseId:reservation.targetEntryId,workerCount:0},deployId)).toBeNull();
        const freePort=async()=>{const probe=createNetServer();probe.listen(0,'127.0.0.1');await once(probe,'listening');const a=probe.address();if(!a||typeof a==='string')throw new Error('fixture port');const port=a.port;await new Promise<void>(resolve=>probe.close(()=>resolve()));return port;};
        const appDir=process.env.MRNODE_EMERGENCY_NEXT_APP_DIR||'',localPort=await freePort(),publicPort=await freePort(),publicHost='127.0.0.1:'+publicPort,runtimePem=provider.publicKey.export({type:'spki',format:'pem'}).toString(),
            runtimePrivate=provider.privateKey.export({type:'pkcs8',format:'pem'}).toString();
        expect(()=>createRecoveryLaunchGate({scope:{installationId,operationId:manifest.releaseId,revision:openState.revision,deploymentId:deployId,databaseId:reservation.targetEntryId,authSecretFingerprint:manifest.newAuthSecretFingerprint},runtimeEnv:{NODE_ENV:'test',DATABASE_URL:runtimeUrl,AUTH_SECRET:oldAuthSecret},operatorPublicKey:runtimePem,launch:()=>true})).toThrow();
        const gate=createRecoveryLaunchGate({scope:{installationId,operationId:manifest.releaseId,revision:openState.revision,deploymentId:deployId,databaseId:reservation.targetEntryId,authSecretFingerprint:manifest.newAuthSecretFingerprint},
            runtimeEnv:{NODE_ENV:appDir?'production':'test',PATH:process.env.PATH,DATABASE_URL:runtimeUrl,AUTH_SECRET:newAuthSecret,AUTH_TRUST_HOST:'true',AUTH_URL:'http://'+publicHost,MRNODE_BACKGROUND_SYNC_ENABLED:'0',MRNODE_DATABASE_BACKUP_UI_ENABLED:'1',MRNODE_DATABASE_BACKUP_OWNER_ID:ownerId,NEXT_TELEMETRY_DISABLED:'1'},operatorPublicKey:runtimePem,
            launch(env){expect(authFingerprint(env.AUTH_SECRET!)).toBe(manifest.newAuthSecretFingerprint);expect(env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS).toBe('1');
                if(appDir)return spawn(process.execPath,[join(appDir,'node_modules/next/dist/bin/next'),'start','--hostname','127.0.0.1','--port',String(localPort)],{cwd:appDir,env:{...env},stdio:'ignore'});
                return spawn(process.execPath,['-e',`require('node:http').createServer((_,r)=>r.end('synthetic emergency runtime')).listen(${localPort},'127.0.0.1')`],{stdio:'ignore',env:{NODE_ENV:'test',PATH:process.env.PATH}});}});
        const exactTargetRole=async()=>{
            const [r]=await target.$queryRaw<Array<{login:boolean;connect:boolean}>>`SELECT rolcanlogin AS login,has_database_privilege(${runtimeRole},current_database(),'CONNECT') AS connect FROM pg_roles WHERE rolname=${runtimeRole}`;
            return r;
        };
        const privateReadiness=async()=>{
            try{
                if(!activeRuntime)return false;
                const active=await activeRuntime.userCompany.findMany({where:{isActive:true},select:{userId:true,companyId:true,role:true}});
                const mds=await activeRuntime.declaration.findMany({select:{mrn:true}});
                return active.length===1&&active[0].userId===u.id&&active[0].companyId===c.id&&active[0].role==='OWNER'&&mds.some(md=>md.mrn==='SYNTHETIC-001')&&mds.some(md=>md.mrn==='SYNTHETIC-002')&&
                    (await activeRuntime.user.count({where:{recoveryLockedAt:{not:null}}}))===1&&(await activeRuntime.company.count({where:{customsToken:{not:null}}}))===0;
            }catch{return false;}
        };
        trafficGate=createRecoveryTrafficGate({challenge:gate.challenge,publicHost,publicProtocol:'http',localPort,operatorPublicKey:runtimePem,verifyPrivateReadiness:privateReadiness,preconfirmProof:{path:'/api/internal/recovery/runtime-proof',authorizationToken:'p'.repeat(48)}});
        trafficGate.server.listen(publicPort,'127.0.0.1');await once(trafficGate.server,'listening');
        expect((await fetch('http://'+publicHost+'/')).status).toBe(503);
        const launch=await issueRuntimeLaunchPermit({registry:switcher,claim:openClaim,installationId,challenge:gate.challenge,expectedRuntimeUrl:runtimeUrl,operatorPrivateKey:runtimePrivate,
            observe:async()=>{const b=await exactTargetRole();return {deploymentId:deployId,databaseId:reservation.targetEntryId,exclusiveDirectBinding:true,
                accessVerified:await switcher.verifyTargetAuthorizationAtOpen(manifest.releaseId,openState.revision),oldRuntimeClosed:await sourceFenced(),targetRuntimeClosed:!b.login&&!b.connect,workerCount:0};},
            openExactRuntimeRole:async()=>{ // privileged disposable local fixture only, real provider-specific role operator still required
                expect(await sourceFenced()).toBe(true);
                expect(await switcher.verifyTargetAuthorizationAtOpen(manifest.releaseId,openState.revision)).toBe(true);
                await other.$executeRawUnsafe(`GRANT CONNECT ON DATABASE "${targetDatabase}" TO "${runtimeRole}"`);
                await other.$executeRawUnsafe(`ALTER ROLE "${runtimeRole}" LOGIN`);
            }});
        expect(launch).not.toBeNull();
        child=gate.release(launch!)!;expect(child).toBeTruthy();expect(gate.release(launch!)).toBeNull();
        expect(trafficGate.attachChild(child)).toBe(true);
        activeRuntime=client(38533,runtimeRole,targetDatabase);
        expect(await privateReadiness()).toBe(true);
        for(let n=0;n<(appDir?150:50);n++){try{if((await fetch('http://127.0.0.1:'+localPort+'/',{redirect:'manual'})).status<500)break;}catch{}await new Promise(resolve=>setTimeout(resolve,appDir?100:20));}
        expect((await fetch('http://'+publicHost+'/')).status).toBe(503);
        expect(trafficGate.markPrivateReady()).toBe(true);
        expect(await trafficGate.admit(launch!)).toBe(false);
        const trafficPermit=await issueRuntimeTrafficPermit({registry:switcher,claim:openClaim,installationId,challenge:gate.challenge,expectedRuntimeUrl:runtimeUrl,operatorPrivateKey:runtimePrivate,
            observe:async()=>{const b=await exactTargetRole();return {deploymentId:deployId,databaseId:reservation.targetEntryId,exclusiveDirectBinding:true,
                accessVerified:await switcher.verifyTargetAuthorizationAtOpen(manifest.releaseId,openState.revision),oldRuntimeClosed:await sourceFenced(),targetRuntimeOpen:b.login&&b.connect,
                privateRuntimeReady:await privateReadiness(),workerCount:0};}});
        expect(trafficPermit).not.toBeNull();expect(await trafficGate.admit(trafficPermit!)).toBe(true);
        expect(await trafficGate.admit(trafficPermit!)).toBe(false);
        expect((await fetch('http://'+publicHost+'/')).status).toBe(503);
        expect((await switcher.read())?.catalog.activeDatabaseId).toBe('source');
        expect(await sourceFenced()).toBe(true);expect(await privateReadiness()).toBe(true);
        expect(await switcher.verifyTargetAuthorizationAtOpen(manifest.releaseId,openState.revision)).toBe(true);
        expect(await switcher.completeRuntimeOpenClaim({claimId:openClaim.claimId,challenge:gate.challenge,bootstrap:correctRequest,proofIssuedAtMs:Date.now()})).toMatchObject({phase:'done',activeId:reservation.targetEntryId});
        expect(trafficGate.confirmDurable()).toBe(true);
        if(appDir){
            const baseUrl='http://'+publicHost,jar=new Map<string,string>();
            const req=async(path:string,init:RequestInit={})=>{
                const headers=new Headers(init.headers);if(jar.size)headers.set('Cookie',Array.from(jar.entries()).map(([k,v])=>k+'='+v).join('; '));
                const response=await fetch(baseUrl+path,{...init,redirect:'manual',headers});
                for(const cookie of response.headers.getSetCookie()){const first=cookie.split(';')[0],i=first.indexOf('=');if(i>0)jar.set(first.slice(0,i),first.slice(i+1));}
                return response;
            };
            const login=async(loginEmail:string,password:string)=>{
                jar.clear();const csrf=await req('/api/auth/csrf');expect(csrf.status).toBe(200);
                const {csrfToken}=await csrf.json();
                const form=new URLSearchParams({csrfToken,email:loginEmail,password,callbackUrl:baseUrl+'/dashboard'});
                const logged=await req('/api/auth/callback/credentials',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form});
                expect([200,302,303,307]).toContain(logged.status);
                const session=await req('/api/auth/session');expect(session.status).toBe(200);return session.json();
            };
            const unauth=await req('/api/declarations/fictional-md');expect(unauth.status).toBe(401);
            const previousToken=await encode({secret:oldAuthSecret,salt:'authjs.session-token',token:{sub:u.id,email,sessionVersion:14},maxAge:60});
            const stale=await fetch(baseUrl+'/api/declarations/fictional-md',{headers:{Cookie:'authjs.session-token='+previousToken}});
            expect(stale.status).toBe(401);
            const newSession=await login(email,'fresh-fictional-password');
            expect(newSession.user).toMatchObject({id:u.id,email,companies:[{companyId:c.id,role:'OWNER'}]});
            const granted=await req('/api/declarations/fictional-md');expect(granted.status).toBe(200);expect(await granted.json()).toMatchObject({id:'fictional-md',xmlData:'fictional declaration payload'});
            expect((await req('/api/declarations/unrelated-md')).status).toBe(404);
            const forbidden=await req('/dashboard/admin/backups'),forbiddenBody=await forbidden.text();
            // Next streaming notFound may have committed HTTP 200. Check the actual denied body, not a status alone.
            expect(forbidden.status===200?(/NEXT_HTTP_ERROR_FALLBACK;404|This page could not be found|404: This page/.test(forbiddenBody)&&!/<h1[^>]*>Резервні копії та бази<\/h1>/.test(forbiddenBody)):[302,303,307,308,403,404].includes(forbidden.status)).toBe(true);
            const adminSession=await login(GOOGLE_ADMIN_EMAIL,'fictional-new-system-owner-password');
            expect(adminSession.user).toMatchObject({id:currentOperator.id,email:GOOGLE_ADMIN_EMAIL,companies:[]});
            const adminPage=await req('/dashboard/admin/backups');expect(adminPage.status).toBe(200);expect(await adminPage.text()).toContain('Резервні копії та бази');
        }else{
            const live=await fetch('http://'+publicHost+'/');expect(live.status).toBe(200);expect(await live.text()).toBe('synthetic emergency runtime');
        }
        const final=await switcher.read();expect(final?.operation).toBeNull();expect(final?.catalog.activeDatabaseId).toBe(reservation.targetEntryId);
        expect(final?.catalog.entries.find(e=>e.id==='source')).toMatchObject({state:'retired',retentionHold:true});
        expect(await sourceFenced()).toBe(true);expect(await privateReadiness()).toBe(true);
        const [promoted]=await control.$queryRaw<Array<{done:boolean}>>`SELECT emergency_promoted_at IS NOT NULL AS done FROM mrnode_control.restore_request WHERE restore_id=${restoreId}::uuid`;
        expect(promoted.done).toBe(true);
        const postLaunchBackup=await realFixtureArchive({role:runtimeRole,database:targetDatabase,backupDb:'qa_later_backup_'+suffix,folder:keyRoot!});
        if(verifiedBackupDigest)expect(postLaunchBackup).toMatch(/^[a-f0-9]{64}$/);
        await activeRuntime.$disconnect();activeRuntime=undefined;
        await other.$executeRawUnsafe(`ALTER ROLE "${runtimeRole}" NOLOGIN`);
        trafficGate.stop();await new Promise<void>(resolve=>trafficGate!.server.close(()=>resolve()));
        if(child.exitCode===null){const ended=once(child,'exit');child.kill('SIGTERM');await ended;}child=undefined;

    }finally{if(trafficGate){trafficGate.stop();trafficGate.server.close();}if(child&&child.exitCode===null)child.kill('SIGTERM');if(activeRuntime)await activeRuntime.$disconnect();if(keyRoot)await rm(keyRoot,{recursive:true,force:true});await Promise.allSettled([control,controlOp,offline,ordinary,reapprovalOp,releaseOp,switchOp,other,source,target,...(reopened?[reopened]:[])].map(x=>x.$disconnect()));}
},70000);
