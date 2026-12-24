// @vitest-environment node
import {createHash,generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto';
import {execFile as execFileCb,spawnSync} from 'node:child_process';
import {createServer} from 'node:https';
import {createIndependentOperatorRouter,createIndependentOperatorTlsServer} from './independent-operator-router';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import {promisify} from 'node:util';
import {PrismaClient} from '@prisma/client';
import bcrypt from 'bcryptjs';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {createBackupBindingProofIssuer} from './backup-binding-proof';
import {createBackupProofHandler} from './backup-proof-transport';
import {stageVerifiedDatabaseBackup} from './import';
import {createRestoreStageOperator} from './restore-stage-transport';
import {PostgresRestoreUploadTickets} from './restore-upload-ticket';
import {PostgresRestoreRequests,type RestoreReservation,type RestoredCandidateObservation} from './restore-request';
import {issueOfflineRestorePlan} from './restore-plan-authority';
import {createRestorePlanOperatorHandler} from './restore-plan-transport';
import {createRestoreVerifyOperatorHandler} from './restore-verify-transport';
import {createSwitchAdmissionOperatorHandler} from './switch-admission-transport';
import {createSwitchAdmissionAuthority} from './switch-admission-authority';
import {verifyAndRegisterRestoredCandidate} from './restore-verify-authority';
import {restoreVerifiedDatabaseBackup} from '../../../scripts/restore-verified-database-backup.mjs';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';
import {PostgresOfflineOwnerRecovery,ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
import {requestOfflineRecoveryPlan} from '../../../scripts/mrnode-offline-owner.mjs';
import {createOfflineRecoveryWorkflow} from './offline-recovery-workflow';
import {collectRecoveryAccessEvidence,compareObservedRecoveryEvidence} from './recovery-access-observer';
import {readRuntimeRestoreStatus} from './runtime-restore-status';
import {bindOrdinaryRestoreObservation,createOrdinaryRestoreCandidateObserver,type RestoreCandidatePhysicalProof} from './restore-candidate-observer';

const enabled=process.env.MRNODE_RUNTIME_DOWNLOAD_ROUTE_FIXTURE==='1';
const auth=vi.hoisted(()=>vi.fn());
vi.mock('@/auth',()=>({auth}));
vi.mock('@/lib/admin-company-access',()=>({ADMIN_EMAIL:'owner@example.invalid'})); // synthetic exact owner only
const execFile=promisify(execFileCb);
const installation='1ff4eff6-e926-46c8-a967-5f6901de50b9';

it.runIf(enabled)('real owner route, HTTPS independent proof, PostgreSQL lease, password and encrypted pg_dump',async()=>{
    const root=process.env.MRNODE_ROUTE_FIXTURE_ROOT!;
    const ca=join(root,'fixture.crt');
    const make=(role:string,which:'source'|'control')=>`postgresql://${role}:fixture-local-only@${which==='source'?'localhost:38543/qa_application':'127.0.0.1:38544/qa_control'}?sslmode=require&sslaccept=strict&sslcert=${ca}`;
    expect(process.env.DATABASE_URL).toBe(make('qa_download_app','source'));
    const source=new PrismaClient({datasources:{db:{url:make('qaprovision','source')}}});
    const control=new PrismaClient({datasources:{db:{url:make('qaprovision','control')}}});
    const proofRead=new PrismaClient({datasources:{db:{url:make('qa_download_control_read','control')}}});
    const restoreRegistryClient=new PrismaClient({datasources:{db:{url:make('qa_restore_request','control')}}});
    const targetUrl=(database:string)=>`postgresql://qaprovision:fixture-local-only@127.0.0.1:38546/${database}?sslmode=require&sslaccept=strict&sslcert=${ca}`;
    const offlineIdentityClient=new PrismaClient({datasources:{db:{url:make('qa_offline_owner','control')}}});
    const offlineTicketClient=new PrismaClient({datasources:{db:{url:make('qa_upload_control_stage','control')}}});
    const switchClient=new PrismaClient({datasources:{db:{url:make('qa_switch_admission','control')}}});
    const targetOperator=new PrismaClient({datasources:{db:{url:targetUrl('postgres')}}});
    let restored:PrismaClient|null=null;
    const owner={id:'fixture-owner',email:'owner@example.invalid'};
    const password='synthetic-test-password';
    const signer=generateKeyPairSync('ed25519'),operator=generateKeyPairSync('ed25519');
    const ageIdentity=join(root,'offline-fixture.agekey');
    let server:ReturnType<typeof createServer>|null=null,offlineServer:ReturnType<typeof createServer>|null=null;
    let stageOperator:ReturnType<typeof createRestoreStageOperator>|null=null;
    try{
        const hash=await bcrypt.hash(password,4);
        // Full Prisma migrations have run on the disposable source.
        const company=await source.company.create({data:{id:'fixture-company',name:'Fictional QA',edrpou:'00000009',customsToken:null}});
        await source.user.create({data:{id:owner.id,email:owner.email,passwordHash:hash,sessionVersion:1,role:'ADMIN',companyId:company.id,activeCompanyId:company.id}});
        await source.userCompany.create({data:{userId:owner.id,companyId:company.id,role:'OWNER'}});
        const viewer=await source.user.create({data:{id:'fixture-viewer',email:'viewer@example.invalid',passwordHash:await bcrypt.hash('fixture-viewer-password',4),sessionVersion:1,role:'BROKER'}});
        await source.userCompany.create({data:{userId:viewer.id,companyId:company.id,role:'VIEWER',isActive:false}});
        const declared=new Date('2026-12-10T10:00:00Z');
        await source.declaration.create({data:{id:'fixture-declaration',companyId:company.id,customsId:'fictional-customs-id',
            mrn:'26UA000000000001U1',status:'CLEARED',date:declared,summary:{create:{registeredDate:declared,customsCompletedAt:declared,declarationType:'ІМ / 40 / ДЕ',invoiceValue:500,invoiceCurrency:'EUR'}}}});

        const getIdentity=async(db:PrismaClient)=>(await db.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text id FROM pg_control_system()`)[0]?.id;
        const sourceIdentity=await getIdentity(source);
        expect(sourceIdentity).not.toBe(await getIdentity(control));
        const expected={entryId:'source',entryRevision:2,providerResource:'local-physical-source',destination:{host:'localhost',port:38543,database:'qa_application'}};
        const registry=new PostgresControlRegistry(proofRead,installation);
        const issuer=createBackupBindingProofIssuer({installationId:installation,
            operatorPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            provisionedTarget:id=>id===expected.entryId?expected:null,
            readInventory:()=>registry.read(),
            observeTarget:async()=>await getIdentity(source)===sourceIdentity?
                {binding:'exclusive-direct',providerResource:expected.providerResource,destination:expected.destination}:null});
        const token='synthetic-only-proof-caller-token-0123456789';
        const proofHandler=createBackupProofHandler({callerToken:token,issue:issuer});
        const stageToken='synthetic-only-stage-caller-token-0123456789';
        const stageRead=new PostgresRestoreUploadTickets(proofRead,installation);
        stageOperator=createRestoreStageOperator({installationId:installation,callerToken:stageToken,stagingRoot:root,
            trustedArchiveSigner:signer.publicKey,proofPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            readClaim:claim=>stageRead.readClaimForStage(claim)});
        const planToken='synthetic-only-plan-caller-token-0123456789';
        const requestStore=new PostgresRestoreRequests(restoreRegistryClient,installation);
        let preparedReservation:RestoreReservation|null=null;
        let provisionCount=0;
        const planHandler=createRestorePlanOperatorHandler({installationId:installation,callerToken:planToken,
            issue:async(reservation,signal)=>{
                preparedReservation=reservation;
                return issueOfflineRestorePlan({
                    reservation,registry:requestStore,operatorPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
                    trustedArchiveSigner:signer.publicKey,signal,
            provisionAndVerifyTarget:async r=>{
                provisionCount++;
                expect(await getIdentity(targetOperator)).not.toBe(sourceIdentity);
                // Unique names generated by the independent reservation, not
                // passed to a production SQL endpoint. Provision fixture only.
                expect(r.targetDatabase).toMatch(/^mrnode_restore_[a-f0-9]{16}$/);
                expect(r.targetRole).toMatch(/^mrnode_restore_role_[a-f0-9]{16}$/);
                const roleExpiresAt=new Date(Date.now()+300000);
                await targetOperator.$executeRawUnsafe(`CREATE ROLE "${r.targetRole}" LOGIN PASSWORD 'fixture-local-only' VALID UNTIL '${roleExpiresAt.toISOString()}'`);
                // Restricted dedicated cluster: no other database login.
                await targetOperator.$executeRawUnsafe('REVOKE CONNECT ON DATABASE postgres,template1 FROM PUBLIC');
                await targetOperator.$executeRawUnsafe(`CREATE DATABASE "${r.targetDatabase}" OWNER "${r.targetRole}"`);
                restored=new PrismaClient({datasources:{db:{url:targetUrl(r.targetDatabase)}}});
                const tableCount=await restored.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'`;
                const rights=await targetOperator.$queryRaw<Array<{safe:boolean;expires:Date}>>`SELECT NOT(rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls) AS safe,rolvaliduntil AS expires
                    FROM pg_roles WHERE rolname=${r.targetRole}`;
                expect(tableCount[0].n).toBe(0);expect(rights[0].safe).toBe(true);
                const roles=await targetOperator.$queryRaw<Array<{runtime:boolean}>>`SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='qa_download_app') AS runtime`;
                expect(roles[0].runtime).toBe(false);
                expect(rights[0].expires.getTime()).toBeGreaterThan(Date.now());
                return {resource:'local-physical-restored',sourceResource:'local-physical-source',sourceHost:'localhost',
                    url:`postgresql://${r.targetRole}:fixture-local-only@127.0.0.1:38546/${r.targetDatabase}?sslmode=verify-full`,
                    database:r.targetDatabase,role:r.targetRole,caSha256:createHash('sha256').update(await readFile(ca)).digest('hex'),
                    physicalSeparation:true,empty:true,runtimeLoginClosed:true,restoreRoleRestricted:true,roleExpiresAtMs:rights[0].expires.getTime()};
            },

                });
            },
        });
        const verifyToken='synthetic-only-verify-caller-token-0123456789';
        let verifiedArtifact:{sourceArtifact:string;targetArtifact:string;sourceMigration:string;targetMigration:string}|null=null;
        let verifyObserver:((target:{resource:string;database:string;role:string},r:RestoreReservation,signal:AbortSignal)=>Promise<RestoredCandidateObservation|null>)|null=null;
        const verifyHandler=createRestoreVerifyOperatorHandler({installationId:installation,callerToken:verifyToken,
            verify:(reservation,signal)=>verifyAndRegisterRestoredCandidate({registry:requestStore,reservation,signal,
                observe:async(target,r,cancel)=>verifyObserver?verifyObserver(target,r,cancel):null})});
        const switchToken='synthetic-only-switch-caller-token-0123456789';
        const switchHandler=createSwitchAdmissionOperatorHandler({installationId:installation,callerToken:switchToken,
            admit:createSwitchAdmissionAuthority({registry:new PostgresControlRegistry(switchClient,installation),deploymentSupported:true,expectedWorkerCount:0})});
        const operatorOrigin='https://127.0.0.1:38545',operatorTls={key:await readFile(join(root,'fixture.key')),cert:await readFile(ca)};
        server=createIndependentOperatorTlsServer({origin:operatorOrigin,tls:operatorTls,handle:createIndependentOperatorRouter({
            origin:operatorOrigin,proof:proofHandler,stage:req=>stageOperator!.handle(req),plan:planHandler,verify:verifyHandler,switchAdmission:switchHandler,
        })});
        server.listen(38545,'127.0.0.1');await once(server,'listening');
        await execFile('/usr/bin/age-keygen',['-o',ageIdentity]);
        const recipient=(await execFile('/usr/bin/age-keygen',['-y',ageIdentity])).stdout.trim();
        const settings={
            MRNODE_DATABASE_BACKUP_UI_ENABLED:'1',MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED:'1',MRNODE_DATABASE_BACKUP_OWNER_ID:owner.id,
            MRNODE_DATABASE_CONTROL_INSTALLATION_ID:installation,MRNODE_DATABASE_CONTROL_READ_URL:make('qa_download_control_read','control'),
            MRNODE_DATABASE_CONTROL_DOWNLOAD_URL:make('qa_download_control_lease','control'),MRNODE_DATABASE_CONTROL_REAUTH_URL:make('qa_download_control_reauth','control'),
            MRNODE_DATABASE_BACKUP_EXPORT_URL:'postgresql://qa_download_reader:fixture-local-only@localhost:38543/qa_application?sslmode=verify-full',
            MRNODE_DATABASE_BACKUP_CA_FILE:ca,MRNODE_DATABASE_BACKUP_ENTRY_ID:'source',MRNODE_DATABASE_BACKUP_ENTRY_REVISION:'2',
            MRNODE_DATABASE_BACKUP_PROVIDER_RESOURCE:expected.providerResource,MRNODE_DATABASE_BACKUP_AGE_RECIPIENT:recipient,
            MRNODE_DATABASE_BACKUP_SIGNER_PRIVATE_KEY:signer.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            MRNODE_DATABASE_BACKUP_PROOF_PUBLIC_KEY:operator.publicKey.export({type:'spki',format:'pem'}).toString(),
            MRNODE_DATABASE_BACKUP_ORIGIN:'https://app.fixture.invalid',MRNODE_DATABASE_BACKUP_PROOF_ORIGIN:'https://127.0.0.1:38545',
            MRNODE_DATABASE_BACKUP_PROOF_CALLER_TOKEN:token,
            MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED:'1',MRNODE_DATABASE_CONTROL_UPLOAD_URL:make('qa_upload_control_stage','control'),
            MRNODE_DATABASE_BACKUP_STAGE_ORIGIN:'https://127.0.0.1:38545',MRNODE_DATABASE_BACKUP_STAGE_CALLER_TOKEN:stageToken,
            MRNODE_DATABASE_BACKUP_RESTORE_PREPARE_ENABLED:'1',MRNODE_DATABASE_CONTROL_RESTORE_REQUEST_URL:make('qa_restore_request_app','control'),
            MRNODE_DATABASE_BACKUP_RESTORE_OPERATOR_ORIGIN:'https://127.0.0.1:38545',MRNODE_DATABASE_BACKUP_RESTORE_CALLER_TOKEN:planToken,
            MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_ENABLED:'1',MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_CALLER_TOKEN:verifyToken,
            MRNODE_DATABASE_BACKUP_SWITCH_ENABLED:'1',MRNODE_DATABASE_BACKUP_SWITCH_CALLER_TOKEN:switchToken,
        };
        for(const [k,v] of Object.entries(settings))vi.stubEnv(k,v);
        const {POST}=await import('@/app/api/admin/backups/download/route');
        const request=(pw:string,revision=2)=>new Request('https://app.fixture.invalid/api/admin/backups/download',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/json','Sec-Fetch-Site':'same-origin'},
            body:JSON.stringify({command:{kind:'download',activeDatabaseId:'source',catalogRevision:revision},password:pw}),
        });
        auth.mockResolvedValue({user:{...owner,id:'wrong-fixture'}});
        expect((await POST(request(password))).status).toBe(403);
        auth.mockResolvedValue({user:owner});
        expect((await POST(request('wrong-password'))).status).toBe(403);
        const unavailable=await POST(request(password,1));expect(unavailable.status).toBe(503);
        expect(unavailable.headers.has('Content-Disposition')).toBe(false);
        const result=await POST(request(password));
        expect(result.status).toBe(200);
        expect(result.headers.get('content-disposition')).toBe('attachment; filename="mrnode-backup.mrnode"');
        const envelope=Buffer.from(await result.arrayBuffer());
        expect(envelope.subarray(0,8).toString()).toBe('MRNODE01');
        expect(envelope.includes('fictional-secret-marker')).toBe(false);
        const staged=await stageVerifiedDatabaseBackup(Readable.from([envelope]),{trustedSigner:signer.publicKey,stagingRoot:root});
        await staged.release();
        const ciphertext=join(root,'ciphertext.age');await writeFile(ciphertext,envelope.subarray(72),{mode:0o600,flag:'wx'});
        const plaintext=spawnSync('/usr/bin/age',['--decrypt','-i',ageIdentity,ciphertext],{maxBuffer:1024*1024,timeout:10000});
        expect(plaintext.status).toBe(0);
        const listing=spawnSync('/usr/bin/pg_restore',['--list'],{input:plaintext.stdout,encoding:'utf8',timeout:10000});
        expect(listing.status).toBe(0);expect(listing.stdout).toContain('fictional_records');
        expect(listing.stdout).toContain('TABLE DATA');
        const {POST:authorize}=await import('@/app/api/admin/backups/restore/authorize/route');
        const {POST:upload}=await import('@/app/api/admin/backups/restore/stage/route');
        const authz=()=>authorize(new Request('https://app.fixture.invalid/api/admin/backups/restore/authorize',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/json'},
            body:JSON.stringify({catalogRevision:2,password}),
        }));
        const stage=(grant:{ticket:string},bytes:Buffer)=>upload(new Request('https://app.fixture.invalid/api/admin/backups/restore/stage',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/octet-stream',
                'Content-Length':String(bytes.length),Authorization:'Bearer '+grant.ticket},body:Uint8Array.from(bytes),
        }));
        const dbCount=async()=>(await source.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM pg_database`)[0]?.n;
        const before=await dbCount();
        const badAuth=await authz();expect(badAuth.status).toBe(200);
        const badGrant=await badAuth.json(),tampered=Buffer.from(envelope);tampered[tampered.length-1]^=1;
        expect((await stage(badGrant,tampered)).status).not.toBe(200);
        expect((await stage(badGrant,envelope)).status).toBe(409);
        // Fixture provisioner simulates ticket expiry; no app permission to reset.
        await control.$executeRaw`UPDATE mrnode_control.restore_upload_ticket SET expires_at=clock_timestamp()-interval '1 second'
            WHERE installation_id=${installation}::uuid`;
        const stageAuth=await authz();expect(stageAuth.status).toBe(200);
        const stageGrant=await stageAuth.json(),stagedResponse=await stage(stageGrant,envelope);
        expect(stagedResponse.status).toBe(200);
        expect(await stagedResponse.json()).toEqual({status:'verified',receiptId:stageGrant.receiptId});
        expect((await stage(stageGrant,envelope)).status).toBe(409);
        expect(await dbCount()).toBe(before);
        expect(await source.$queryRaw`SELECT note FROM fictional_records`).toEqual([{note:'fictional-secret-marker'}]);
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('source');
        // Explicit owner password and independent durable reservation through the actual cabinet route.
        expect(await readRuntimeRestoreStatus()).toBe('idle');
        const {POST:prepare}=await import('@/app/api/admin/backups/restore/prepare/route');
        const prepared=await prepare(new Request('https://app.fixture.invalid/api/admin/backups/restore/prepare',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/json'},
            body:JSON.stringify({receiptId:stageGrant.receiptId,catalogRevision:2,password}),
        }));
        expect(prepared.status).toBe(200);
        expect(prepared.headers.get('content-disposition')).toContain('mrnode-restore-plan.json');
        const signedPlan=await prepared.json();
        const reservation=preparedReservation as RestoreReservation|null;
        if(!reservation)throw new Error('Fixture reservation missing');
        expect(provisionCount).toBe(1);
        expect(await readRuntimeRestoreStatus()).toBe('plan-issued');
        const planPath=join(root,'signed-restore-plan.json'),operatorPem=join(root,'operator.pem'),archivePem=join(root,'archive.pem'),backupPath=join(root,'verified-local.mrnode');
        await writeFile(planPath,JSON.stringify(signedPlan),{mode:0o600,flag:'wx'});
        await writeFile(operatorPem,operator.publicKey.export({type:'spki',format:'pem'}),{mode:0o600,flag:'wx'});
        await writeFile(archivePem,signer.publicKey.export({type:'spki',format:'pem'}),{mode:0o600,flag:'wx'});
        await writeFile(backupPath,envelope,{mode:0o600,flag:'wx'});
        const restoredResult=await restoreVerifiedDatabaseBackup({planPath,operatorPem,archivePem,backupPath,identityPath:ageIdentity,caPath:ca,
            ageExecutable:'/usr/bin/age',pgRestoreExecutable:'/usr/bin/pg_restore'});
        expect(restoredResult.restoreId).toBe(reservation.restoreId);
        verifyObserver=async(target,r,signal)=>{
            if(signal.aborted||r.restoreId!==reservation.restoreId||target.resource!=='local-physical-restored'||target.database!==r.targetDatabase||target.role!==r.targetRole)return null;
        await targetOperator.$executeRawUnsafe(`ALTER ROLE "${reservation.targetRole}" NOLOGIN`);
        const restoredDb=restored as PrismaClient|null;
        expect(restoredDb).not.toBeNull();
        expect(await restoredDb!.$queryRaw`SELECT note FROM fictional_records`).toEqual([{note:'fictional-secret-marker'}]);
        expect(await source.$queryRaw`SELECT note FROM fictional_records`).toEqual([{note:'fictional-secret-marker'}]);
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('source');
        // Full migrated application schema plus selected integrity and access
        // evidence on the restored database; independent authority is known
        // synthetic fixture, not a claim about production access coverage.
        const migrations=(db:PrismaClient)=>db.$queryRaw<Array<{migration_name:string;checksum:string}>>`
            SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name`;
        const sourceMigrations=await migrations(source);
        expect(sourceMigrations.length).toBeGreaterThan(10);
        expect(await migrations(restoredDb!)).toEqual(sourceMigrations);
        expect(await restoredDb!.declaration.findMany({select:{mrn:true,companyId:true,status:true}})).toEqual(
            await source.declaration.findMany({select:{mrn:true,companyId:true,status:true}}));
        const accounts=async(db:PrismaClient)=>db.user.findMany({orderBy:{id:'asc'},select:{id:true,email:true,role:true,sessionVersion:true,
            passwordHash:true,companyId:true,activeCompanyId:true}});
        expect(await accounts(restoredDb!)).toEqual(await accounts(source));
        expect(await restoredDb!.company.findMany({select:{id:true,isActive:true,deletedAt:true,customsToken:true}})).toEqual(
            await source.company.findMany({select:{id:true,isActive:true,deletedAt:true,customsToken:true}}));
        expect(await restoredDb!.userCompany.findMany({orderBy:{userId:'asc'},select:{userId:true,companyId:true,role:true,isActive:true}})).toEqual(
            await source.userCompany.findMany({orderBy:{userId:'asc'},select:{userId:true,companyId:true,role:true,isActive:true}}));
        // The fixture has no OAuth identities, invitations or pending sync
        // jobs; assert preservation rather than assuming absence in recovery.
        for(const db of [source,restoredDb!]){
            expect(await db.googleIdentity.count()).toBe(0);expect(await db.companyInvitation.count()).toBe(0);
            expect(await db.syncJob.count()).toBe(0);expect(await db.passwordReset.count()).toBe(0);
        }
        const accessKey=randomBytes(32);
        const beforeAccess=await collectRecoveryAccessEvidence(source,accessKey),afterAccess=await collectRecoveryAccessEvidence(restoredDb!,accessKey);
        expect(compareObservedRecoveryEvidence(beforeAccess,afterAccess)).toBe(true);
        // Actual historical password and revoked membership drift must deny
        // registration even when declaration/migration counts are unchanged.
        await restoredDb!.userCompany.update({where:{userId_companyId:{userId:viewer.id,companyId:company.id}},data:{isActive:true}});
        expect(compareObservedRecoveryEvidence(beforeAccess,await collectRecoveryAccessEvidence(restoredDb!,accessKey))).toBe(false);
        await restoredDb!.userCompany.update({where:{userId_companyId:{userId:viewer.id,companyId:company.id}},data:{isActive:false}});
        const former=(await restoredDb!.user.findUniqueOrThrow({where:{id:owner.id}})).passwordHash;
        await restoredDb!.user.update({where:{id:owner.id},data:{passwordHash:await bcrypt.hash('different-synthetic-password',4)}});
        const drifted=await collectRecoveryAccessEvidence(restoredDb!,accessKey);
        expect(compareObservedRecoveryEvidence(beforeAccess,drifted)).toBe(false);
        await restoredDb!.user.update({where:{id:owner.id},data:{passwordHash:former}});
        expect(compareObservedRecoveryEvidence(beforeAccess,await collectRecoveryAccessEvidence(restoredDb!,accessKey))).toBe(true);
        if(!beforeAccess||!afterAccess)throw new Error('Fixture artifact evidence missing');
        verifiedArtifact={sourceArtifact:beforeAccess.artifactDigest,targetArtifact:afterAccess.artifactDigest,
            sourceMigration:beforeAccess.migrationDigest,targetMigration:afterAccess.migrationDigest};
        const authority={snapshot:beforeAccess.snapshot,epoch:1,complete:true,coverageVersion:RECOVERY_COVERAGE_VERSION,coverageMask:ALL_RECOVERY_COVERAGE};
        await control.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
            VALUES(${installation}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},${ALL_RECOVERY_COVERAGE},${JSON.stringify(authority.snapshot)}::jsonb)`;
        const noLogin=await targetOperator.$queryRaw<Array<{closed:boolean}>>`SELECT NOT rolcanlogin AS closed FROM pg_roles WHERE rolname=${reservation.targetRole}`;
        expect(noLogin[0].closed).toBe(true);
        const targetIdentity=await getIdentity(restoredDb!);
        expect(targetIdentity).not.toBe(sourceIdentity);
        const physical:RestoreCandidatePhysicalProof={installationId:r.installationId,restoreId:r.restoreId,receiptId:r.receiptId,
            catalogRevision:r.catalogRevision,sourceEntryId:r.sourceEntryId,targetEntryId:r.targetEntryId,
            sourceResource:expected.providerResource,targetResource:target.resource,targetDatabase:target.database,targetRole:target.role,
            sourceDatabase:"qa_application",sourceObserverRole:"qa_source_fixture_reader",targetObserverRole:"qa_target_fixture_reader",
            sourceSystemIdentifier:sourceIdentity,targetSystemIdentifier:targetIdentity,ciphertextSha256:r.ciphertextSha256,
            checkedAtMs:Date.now(),providerIdentityVerified:true,restoreReceiptVerified:true,integrityVerified:true,
            schemaCompatible:true,restoreRoleClosed:true,runtimeLoginClosed:true,backgroundSyncDisabled:true,
            sourceObservationReadOnly:true,targetObservationReadOnly:true};
        // The ordinary adapter cannot register the intentionally stale candidate.
        const proof={reservation:r,target,sourceResource:expected.providerResource,before:physical,after:physical,
            sourceAccess:beforeAccess,authority,nowMs:Date.now()};
        expect(bindOrdinaryRestoreObservation({...proof,candidateAccess:drifted})).toBeNull();
        // Dedicated synthetic read roles: no runtime/provisioning privilege,
        // no membership, only the access artifact tables and physical ID.
        const sourceReaderRole=physical.sourceObserverRole,targetReaderRole=physical.targetObserverRole;
        const setupReader=async(db:PrismaClient,role:string,database:string)=>{
            expect([sourceReaderRole,targetReaderRole]).toContain(role);
            expect(["qa_application",r.targetDatabase]).toContain(database);
            await db.$executeRawUnsafe(`CREATE ROLE "${role}" LOGIN NOINHERIT NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD 'fixture-local-only'`);
            await db.$executeRawUnsafe('GRANT CONNECT ON DATABASE "'+database+'" TO "'+role+'"');
            await db.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO "'+role+'"');
            await db.$executeRawUnsafe('GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO "'+role+'"');
            await db.$executeRawUnsafe('GRANT SELECT ON TABLE public."User",public."Company",public."UserCompany",public."GoogleIdentity",public."PasswordReset",public."CompanyInvitation",public."RegistrationChallenge",public."RegistrationMailBudget",public."_prisma_migrations",public."SyncJob",public."DeclarationRestoreJob",public."OperationLock" TO "'+role+'"');
        };
        await setupReader(source,sourceReaderRole,"qa_application");
        await setupReader(restoredDb!,targetReaderRole,r.targetDatabase);
        const sourceReader=new PrismaClient({datasources:{db:{url:make(sourceReaderRole,'source')}}});
        const targetReaderUrl=new URL(targetUrl(r.targetDatabase));targetReaderUrl.username=targetReaderRole;
        const targetReader=new PrismaClient({datasources:{db:{url:targetReaderUrl.toString()}}});
        try{
            const setup={sourceResource:expected.providerResource,sourceDatabase:physical.sourceDatabase,sourceObserverRole:sourceReaderRole,
                targetObserverRole:targetReaderRole,source:sourceReader,accessKey,
                targetClient:async()=>targetReader,readAuthority:async()=>authority,
                attest:async()=>({...physical,checkedAtMs:Date.now(),sourceSystemIdentifier:await getIdentity(source),
                    targetSystemIdentifier:await getIdentity(restoredDb!)}),};
            const observer=createOrdinaryRestoreCandidateObserver(setup);
            // Accidentally wiring both observations to the source fails before reading candidate accounts.
            expect(await createOrdinaryRestoreCandidateObserver({...setup,targetClient:async()=>sourceReader})(target,r,signal)).toBeNull();
            await restoredDb!.user.update({where:{id:owner.id},data:{passwordHash:await bcrypt.hash('stale-synthetic-password',4)}});
            expect(await observer(target,r,signal)).toBeNull();
            await restoredDb!.user.update({where:{id:owner.id},data:{passwordHash:former}});
            return await observer(target,r,signal);
        }finally{
            accessKey.fill(0);
            await Promise.allSettled([sourceReader.$disconnect(),targetReader.$disconnect()]);
            await source.$executeRawUnsafe('ALTER ROLE "'+sourceReaderRole+'" NOLOGIN PASSWORD NULL');
            await targetOperator.$executeRawUnsafe('ALTER ROLE "'+targetReaderRole+'" NOLOGIN PASSWORD NULL');
        }
        };
        const {POST:verify}=await import('@/app/api/admin/backups/restore/verify/route');
        const verified=await verify(new Request('https://app.fixture.invalid/api/admin/backups/restore/verify',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/json'},
            body:JSON.stringify({catalogRevision:2,password}),
        }));
        expect(verified.status).toBe(200);expect(await verified.json()).toEqual({status:'registered'});
        expect(await readRuntimeRestoreStatus()).toBe('idle');
        const registered=(await registry.read())?.catalog;
        expect(registered?.activeDatabaseId).toBe('source');
        expect(registered?.entries.find(e=>e.id===reservation.targetEntryId)).toMatchObject({state:'restored',managed:true,revision:3});
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('source');
        // The fixture just created a fresh archive of precisely the source
        // and separately restored/verified it. Only the independent fixture
        // operator records that observed evidence, never the cabinet role.
        await control.$executeRaw`INSERT INTO mrnode_control.switch_preflight(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            source_recovery_checked_at,target_checked_at,source_archive_downloadable,source_archive_restored_separately,target_isolated,target_schema_compatible,target_background_disabled,access_epoch,target_snapshot)
            SELECT installation_id,3,'source',2,target_entry_id,candidate_revision,clock_timestamp(),verified_at,true,true,true,true,true,verification_epoch,candidate_snapshot
            FROM mrnode_control.restore_request WHERE restore_id=${reservation.restoreId}::uuid AND completed_at IS NOT NULL`;
        const artifact=verifiedArtifact as {sourceArtifact:string;targetArtifact:string;sourceMigration:string;targetMigration:string}|null;
        if(!artifact)throw new Error('Fixture artifact evidence missing');
        await control.$executeRaw`INSERT INTO mrnode_control.switch_access_artifact(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            access_epoch,source_artifact_digest,target_artifact_digest,source_migration_digest,target_migration_digest,source_quiescent,target_quiescent,checked_at)
            VALUES(${installation}::uuid,3,'source',2,${reservation.targetEntryId},3,1,${artifact.sourceArtifact},${artifact.targetArtifact},
                ${artifact.sourceMigration},${artifact.targetMigration},true,true,clock_timestamp())`;
        const {POST:switchDatabase}=await import('@/app/api/admin/backups/switch/route');
        const admitted=await switchDatabase(new Request('https://app.fixture.invalid/api/admin/backups/switch',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/json'},
            body:JSON.stringify({password,intent:{fromId:'source',toId:reservation.targetEntryId,toRevision:3,catalogRevision:3,confirmation:reservation.targetEntryId}}),
        }));
        expect(admitted.status).toBe(202);expect(await admitted.json()).toEqual({status:'accepted'});
        expect((await registry.read())?.operation?.state.phase).toBe('freeze');
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('source');
        const attempts=await control.$queryRaw<Array<{attempts:number}>>`SELECT attempts FROM mrnode_control.reauth_window WHERE installation_id=${installation}::uuid`;
        expect(attempts[0]?.attempts).toBe(8);
        // A separate independent emergency registry, no application session
        // and no access to the source runtime. The same encrypted synthetic
        // owner file can still be staged and restored to another isolated DB.
        await source.$executeRawUnsafe('ALTER ROLE qa_download_app NOLOGIN');
        await source.$queryRaw`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename='qa_download_app'`;
        const runtimeAttempt=new PrismaClient({datasources:{db:{url:make('qa_download_app','source')}}});
        try{await expect(runtimeAttempt.$queryRaw`SELECT 1`).rejects.toThrow();}finally{await runtimeAttempt.$disconnect();}
        const offlineInstallation=randomUUID(),offlineOwnerKey=generateKeyPairSync('ed25519');
        const offlineCatalog={revision:0,activeDatabaseId:'source',entries:[{id:'source',state:'active',managed:true,retentionHold:false,revision:0,label:'Unavailable synthetic source'}]};
        await control.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${offlineInstallation}::uuid,${JSON.stringify(offlineCatalog)}::jsonb)`;
        await control.$executeRaw`INSERT INTO mrnode_control.owner_recovery_identity(installation_id,owner_id,key_fingerprint,public_key,generation)
            VALUES(${offlineInstallation}::uuid,${owner.id},${ownerRecoveryKeyFingerprint(offlineOwnerKey.publicKey)},${offlineOwnerKey.publicKey.export({type:'spki',format:'pem'}).toString()},1)`;
        const offlineAuth=new PostgresOfflineOwnerRecovery(offlineIdentityClient,offlineInstallation,owner.id);
        const offlineTickets=new PostgresRestoreUploadTickets(offlineTicketClient,offlineInstallation);
        const offlineRequests=new PostgresRestoreRequests(restoreRegistryClient,offlineInstallation);
        const offlineRegistry=new PostgresControlRegistry(proofRead,offlineInstallation);
        let offlineReserved:RestoreReservation|null=null;
        const offlineOrigin='https://127.0.0.1:38547';
        const workflow=createOfflineRecoveryWorkflow({trustedOrigin:offlineOrigin,trustedOperator:operator.publicKey,trustedArchiveSigner:signer.publicKey,auth:offlineAuth,registry:offlineRegistry,tickets:offlineTickets,requests:offlineRequests,
            stageVerifiedEnvelope:async(claim,body,size,signal)=>{
                const f=await stageVerifiedDatabaseBackup(Readable.fromWeb(body as import('node:stream/web').ReadableStream<Uint8Array>),{trustedSigner:signer.publicKey,stagingRoot:root,maxBytes:size,signal});
                try{return {proof:{receiptId:claim.receiptId,ciphertextSha256:f.ciphertextSha256,archiveBytes:f.bytes},discard:()=>f.release()};}
                finally{await f.release();} // owner retains original encrypted file; fixture no leftover
            },
            requestPlan:async(r,signal)=>{
                offlineReserved=r;
                return issueOfflineRestorePlan({reservation:r,registry:offlineRequests,operatorPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),trustedArchiveSigner:signer.publicKey,signal,
                    provisionAndVerifyTarget:async exact=>{
                        expect(await getIdentity(targetOperator)).not.toBe(sourceIdentity);
                        expect(exact.targetDatabase).toMatch(/^mrnode_restore_[a-f0-9]{16}$/);
                        expect(exact.targetRole).toMatch(/^mrnode_restore_role_[a-f0-9]{16}$/);
                        const expires=new Date(Date.now()+300000);
                        await targetOperator.$executeRawUnsafe(`CREATE ROLE "${exact.targetRole}" LOGIN PASSWORD 'fixture-local-only' VALID UNTIL '${expires.toISOString()}'`);
                        await targetOperator.$executeRawUnsafe(`CREATE DATABASE "${exact.targetDatabase}" OWNER "${exact.targetRole}"`);
                        const isolated=new PrismaClient({datasources:{db:{url:targetUrl(exact.targetDatabase)}}});
                        try{expect(await isolated.$queryRaw`SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'`).toEqual([{n:0}]);}
                        finally{await isolated.$disconnect();}
                        return {resource:'local-physical-offline-restored',sourceResource:'local-physical-source',sourceHost:'localhost',
                            url:`postgresql://${exact.targetRole}:fixture-local-only@127.0.0.1:38546/${exact.targetDatabase}?sslmode=verify-full`,
                            database:exact.targetDatabase,role:exact.targetRole,caSha256:createHash('sha256').update(await readFile(ca)).digest('hex'),
                            physicalSeparation:true,empty:true,runtimeLoginClosed:true,restoreRoleRestricted:true,roleExpiresAtMs:expires.getTime()};
                    }});
            },
        });
        offlineServer=createIndependentOperatorTlsServer({origin:offlineOrigin,tls:operatorTls,handle:createIndependentOperatorRouter({origin:offlineOrigin,offline:workflow})});
        offlineServer.listen(38547,'127.0.0.1');await once(offlineServer,'listening');
        const offlinePlanPath=join(root,'offline-owner-plan.json'),offlineKeyPath=join(root,'fixture-offline-owner.pem');
        await writeFile(offlineKeyPath,offlineOwnerKey.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600,flag:'wx'});
        // The one-command local helper exercises the exact same emergency
        // signing/stage/plan flow. Fetch uses in-process synthetic gateway.
        const offlineResult=await requestOfflineRecoveryPlan({privatePath:offlineKeyPath,archivePath:backupPath,operatorOrigin:offlineOrigin,
            installationId:offlineInstallation,planPath:offlinePlanPath,operatorPublicPath:operatorPem,archivePublicPath:archivePem,
            fetchImpl:async(url,init)=>{
                const response=await fetch(url,init);
                if(new URL(String(url)).pathname.endsWith('/stage')){
                    const repeat=await fetch(url,{method:'POST',headers:init?.headers,body:Uint8Array.from(envelope)});
                    expect(repeat.status).toBe(409);
                }
                return response;
            }});
        const offlineDone=await restoreVerifiedDatabaseBackup({planPath:offlinePlanPath,operatorPem,archivePem,backupPath,identityPath:ageIdentity,caPath:ca,
            ageExecutable:'/usr/bin/age',pgRestoreExecutable:'/usr/bin/pg_restore'});
        const isolatedReservation=offlineReserved as RestoreReservation|null;
        if(!isolatedReservation)throw new Error('Missing offline fixture reservation');
        expect(offlineDone.restoreId).toBe(isolatedReservation.restoreId);expect(offlineResult.restoreId).toBe(isolatedReservation.restoreId);
        await targetOperator.$executeRawUnsafe(`ALTER ROLE "${isolatedReservation.targetRole}" NOLOGIN`);
        const isolatedRestored=new PrismaClient({datasources:{db:{url:targetUrl(isolatedReservation.targetDatabase)}}});
        try{
            expect(await isolatedRestored.$queryRaw`SELECT note FROM fictional_records`).toEqual([{note:'fictional-secret-marker'}]);
            expect(await isolatedRestored.declaration.count()).toBe(1);
        }finally{await isolatedRestored.$disconnect();}
        expect((await offlineRegistry.read())?.catalog.activeDatabaseId).toBe('source');
        expect((await offlineRegistry.read())?.catalog.entries).toHaveLength(1); // no unverified active candidate

    }finally{
        vi.unstubAllEnvs();
        await stageOperator?.close();
        if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
        if(offlineServer){offlineServer.closeAllConnections();await new Promise<void>(resolve=>offlineServer!.close(()=>resolve()));}
        await Promise.allSettled([source,control,proofRead,restoreRegistryClient,offlineIdentityClient,offlineTicketClient,switchClient,targetOperator,...(restored?[restored]:[])].map(db=>db.$disconnect()));
    }
},60000);
