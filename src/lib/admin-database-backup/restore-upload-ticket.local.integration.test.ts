// @vitest-environment node
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {PostgresRestoreUploadTickets} from './restore-upload-ticket';
import {PostgresRestoreRequests} from './restore-request';
import {issueOfflineRestorePlan} from './restore-plan-authority';
import {verifyOfflineRestorePlan} from './offline-restore-plan.mjs';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';

const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const client=(role:string)=>new PrismaClient({datasources:{db:{url:'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control?sslmode=disable&connection_limit=1&connect_timeout=2'}}});
const providerCases=[
    {name:'legacy',source:'fixture-source-physical',target:'fixture-restored-physical',sourceHost:'source.invalid',targetHost:'target.invalid'},
    {name:'Neon',source:'neon:synthetic-source:br-source:ep-source:42',target:'neon:synthetic-target:br-target:ep-target:43',sourceHost:'ep-source.c-9.eu-central-1.aws.neon.tech',targetHost:'ep-target.c-10.eu-central-1.aws.neon.tech'},
];
it.runIf(enabled).each(providerCases)('uses independent DB to register $name provider plan, one owner upload and denies replay',async(provider)=>{
    const admin=client('qaprovision'),one=client('qa_upload'),two=client('qa_upload');
    const operatorOne=client('qa_restore_request'),operatorTwo=client('qa_restore_request');
    try{
        const installation=randomUUID();
        const catalog={revision:0,activeDatabaseId:'source',entries:[{id:'source',label:'Fictional source',revision:0,state:'active',managed:true,retentionHold:false}]};
        await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${installation}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        const a=new PostgresRestoreUploadTickets(one,installation),b=new PostgresRestoreUploadTickets(two,installation);
        const owner={id:'fixture-owner',email:'owner@example.invalid',sessionVersion:1};
        const race=await Promise.all([
            a.issue({owner,catalogRevision:0,receiptId:randomUUID()}),
            b.issue({owner,catalogRevision:0,receiptId:randomUUID()}),
        ]);
        expect(race.filter(Boolean)).toHaveLength(1);
        const ticket=race.find(Boolean)!;
        const saved=await admin.$queryRaw<Array<{ticket_digest:string;receipt_id:string}>>`SELECT ticket_digest,receipt_id
            FROM mrnode_control.restore_upload_ticket WHERE installation_id=${installation}::uuid`;
        expect(saved).toHaveLength(1);expect(saved[0].ticket_digest).not.toBe(ticket.ticket);expect(saved[0].receipt_id).toBe(ticket.receiptId);
        expect(await a.issue({owner,catalogRevision:0,receiptId:randomUUID()})).toBeNull();
        expect(await a.claim(ticket.ticket,{...owner,sessionVersion:2})).toBeNull();
        expect(await b.claim(ticket.ticket,{...owner,id:'wrong'})).toBeNull();
        const claims=await Promise.all([a.claim(ticket.ticket,owner),b.claim(ticket.ticket,owner)]);
        expect(claims.filter(Boolean)).toHaveLength(1);
        const claim=claims.find(Boolean)!;
        expect(await a.readClaimForStage(claim)).not.toBeNull();
        expect(await a.readClaimForStage({...claim,catalogRevision:1})).toBeNull();
        expect(await a.claim(ticket.ticket,owner)).toBeNull();
        expect(await a.verifyStage(claim,owner,{receiptId:randomUUID(),ciphertextSha256:'a'.repeat(64),archiveBytes:100})).toBe(false);
        expect(await a.verifyStage(claim,{...owner,sessionVersion:2},{receiptId:claim.receiptId,ciphertextSha256:'a'.repeat(64),archiveBytes:100})).toBe(false);
        const proof={receiptId:claim.receiptId,ciphertextSha256:'a'.repeat(64),archiveBytes:100};
        expect(await a.verifyStage(claim,owner,proof)).toBe(true);
        expect(await a.readClaimForStage(claim)).toBeNull();
        expect(await b.verifyStage(claim,owner,proof)).toBe(false);
        expect(await a.issue({owner,catalogRevision:0,receiptId:randomUUID()})).toBeNull(); // staged receipt occupies one slot
        const ra=new PostgresRestoreRequests(operatorOne,installation),rb=new PostgresRestoreRequests(operatorTwo,installation);
        expect(await ra.reserve({owner,receiptId:claim.receiptId,catalogRevision:0,authorizedRestore:false})).toBeNull();
        const reservations=await Promise.all([ra.reserve({owner,receiptId:claim.receiptId,catalogRevision:0,authorizedRestore:true}),
            rb.reserve({owner,receiptId:claim.receiptId,catalogRevision:0,authorizedRestore:true})]);
        expect(reservations.filter(Boolean)).toHaveLength(1);
        const reservation=reservations.find(Boolean)!;
        const archive=generateKeyPairSync('ed25519'),operator=generateKeyPairSync('ed25519');
        let releaseLock:()=>void=()=>{};
        const lockHeld=new Promise<void>(resolve=>{releaseLock=resolve;});
        let locked!:()=>void;
        const gotLock=new Promise<void>(resolve=>{locked=resolve;});
        let locker:Promise<unknown>|undefined;
        const provision=vi.fn(async()=>{
            // Simulate a late losing request holding the registry row for a
            // short bounded period just as the winner tries to publish.
            locker=admin.$transaction(async tx=>{
                await tx.$queryRaw`SELECT revision FROM mrnode_control.registry WHERE installation_id=${installation}::uuid FOR UPDATE`;
                locked();await lockHeld;
            });
            await gotLock;
            setTimeout(releaseLock,100);
            return {
            resource:provider.target,url:`postgresql://${reservation.targetRole}:fictional-temporary@${provider.targetHost}/${reservation.targetDatabase}?sslmode=verify-full`,
            database:reservation.targetDatabase,role:reservation.targetRole,caSha256:'f'.repeat(64),
            sourceResource:provider.source,sourceHost:provider.sourceHost,physicalSeparation:true as const,empty:true as const,
            runtimeLoginClosed:true as const,restoreRoleRestricted:true as const,roleExpiresAtMs:Date.now()+120000,
        };});
        const options={reservation,operatorPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            trustedArchiveSigner:archive.publicKey,provisionAndVerifyTarget:provision};
        const plans=await Promise.all([issueOfflineRestorePlan({...options,registry:ra}),issueOfflineRestorePlan({...options,registry:rb})]);
        await locker;expect(plans.filter(Boolean)).toHaveLength(1);expect(provision).toHaveBeenCalledOnce();
        expect(verifyOfflineRestorePlan(plans.find(Boolean),operator.publicKey,archive.publicKey).target.database).toBe(reservation.targetDatabase);
        const stored=await admin.$queryRaw<Array<{resource:string;started:boolean;issued:boolean}>>`
            SELECT target_resource AS resource,provision_started_at IS NOT NULL AS started,plan_issued_at IS NOT NULL AS issued
            FROM mrnode_control.restore_request WHERE restore_id=${reservation.restoreId}::uuid`;
        expect(stored).toEqual([{resource:provider.target,started:true,issued:true}]);
        expect(await issueOfflineRestorePlan({...options,registry:rb})).toBeNull();
        expect(provision).toHaveBeenCalledOnce();
        const snapshot={accounts:[{subject:'fixture-owner',enabled:true,sessionVersion:1,credentialEpoch:1,administrator:true}],
            grants:[{subject:'fixture-owner',company:'fictional-company',role:'OWNER' as const}]};
        const observation={restoreId:reservation.restoreId,targetResource:provider.target,targetDatabase:reservation.targetDatabase,
            ciphertextSha256:reservation.ciphertextSha256,checkedAtMs:Date.now(),separatePhysical:true,integrityVerified:true,schemaCompatible:true,
            restoreRoleClosed:true,runtimeLoginClosed:true,backgroundSyncDisabled:true,authorizationEpoch:1,candidateSnapshot:snapshot};
        expect(await ra.registerVerifiedCandidate({reservation,observation,label:'Відновлена'})).toBeNull(); // no independently recorded authority
        await admin.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
            VALUES(${installation}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},1,${JSON.stringify(snapshot)}::jsonb)`;
        expect(await ra.registerVerifiedCandidate({reservation,observation,label:'Відновлена'})).toBeNull(); // incomplete evidence
        await admin.$executeRaw`UPDATE mrnode_control.recovery_authority SET coverage_mask=${ALL_RECOVERY_COVERAGE} WHERE installation_id=${installation}::uuid`;
        expect(await ra.registerVerifiedCandidate({reservation,observation:{...observation,candidateSnapshot:{...snapshot,grants:[]}},label:'Відновлена'})).toBeNull();
        expect(await ra.registerVerifiedCandidate({reservation,observation:{...observation,runtimeLoginClosed:false},label:'Відновлена'})).toBeNull();
        const candidate=await ra.registerVerifiedCandidate({reservation,observation,label:'Відновлена'});
        expect(candidate?.activeDatabaseId).toBe('source');
        expect(candidate?.entries.find(e=>e.id===reservation.targetEntryId)).toMatchObject({state:'restored',managed:true,revision:1});
        expect(await rb.registerVerifiedCandidate({reservation,observation,label:'Відновлена'})).toBeNull();
        // Fixture clock expiry only, never app operator privilege.
        await admin.$executeRaw`UPDATE mrnode_control.restore_upload_ticket SET expires_at=clock_timestamp()-interval '1 second'
            WHERE installation_id=${installation}::uuid`;
        const expired=await a.issue({owner,catalogRevision:1,receiptId:randomUUID()});
        expect(expired).not.toBeNull();
        const stale=await a.claim(expired!.ticket,owner);expect(stale).not.toBeNull();
        await admin.$executeRaw`UPDATE mrnode_control.registry SET revision=2,catalog=${JSON.stringify({...candidate,revision:2})}::jsonb
            WHERE installation_id=${installation}::uuid`;
        expect(await a.verifyStage(stale!,owner,{receiptId:stale!.receiptId,ciphertextSha256:'b'.repeat(64),archiveBytes:100})).toBe(false);
    }finally{await Promise.allSettled([admin,one,two,operatorOne,operatorTwo].map(c=>c.$disconnect()));}
},15000);
