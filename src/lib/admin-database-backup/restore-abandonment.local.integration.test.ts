// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it} from 'vitest';
import {PostgresRestoreRequests,type RestoreReservation} from './restore-request';
import {PostgresRestoreUploadTickets} from './restore-upload-ticket';
import {PostgresRestoreAbandonment,type RestoreAbandonmentObservation} from './restore-abandonment';


const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const client=(role:string)=>new PrismaClient({datasources:{db:{url:'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control?sslmode=disable&connection_limit=1&connect_timeout=2'}}});
const owner={id:'fictional-owner',email:'owner@example.invalid',sessionVersion:1};
const resource='neon:synthetic-target:br-target:ep-target:43';
const catalog={revision:0,activeDatabaseId:'source',entries:[{id:'source',label:'Fictional source',revision:0,state:'active',managed:true,retentionHold:false}]};
const proof=(r:RestoreReservation,kind:'unclaimed'|'target-absent'|'empty-quarantined'):RestoreAbandonmentObservation=>{
    const base={observationId:randomUUID(),checkedAtMs:Date.now(),reservation:r,operatorQuiescent:true as const,
        providerOperationsTerminal:true as const,noPlanPublished:true as const,noCredentialIssued:true as const,
        noRestoreStarted:true as const,noRuntimeAccess:true as const,noSessions:true as const};
    return kind==='empty-quarantined'?{...base,kind,targetResource:resource,emptySchema:true,targetPhysicallySeparate:true,restoreRoleClosed:true}:
        {...base,kind,targetResource:null};
};
it.runIf(enabled)('keeps immutable failure evidence, denies stale or claimed-without-proof, permits a fresh receipt only',async()=>{
    const admin=client('qaprovision'),normal=client('qa_restore_request'),abandon=client('qa_restore_abandon'),upload=client('qa_upload');
    try{
        const installation=randomUUID();
        await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${installation}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        const rr=new PostgresRestoreRequests(normal,installation),a=new PostgresRestoreAbandonment(abandon,installation);
        const u=new PostgresRestoreUploadTickets(upload,installation);
        const fresh=async()=>{
            const ticket=await u.issue({owner,catalogRevision:0,receiptId:randomUUID()});expect(ticket).not.toBeNull();
            const claim=await u.claim(ticket!.ticket,owner);expect(claim).not.toBeNull();
            expect(await u.verifyStage(claim!,owner,{receiptId:ticket!.receiptId,ciphertextSha256:'a'.repeat(64),archiveBytes:100})).toBe(true);
            const r=await rr.reserve({owner,catalogRevision:0,receiptId:ticket!.receiptId,authorizedRestore:true});
            expect(r).not.toBeNull();return r!;
        };
        const args=(r:RestoreReservation,kind:'unclaimed'|'target-absent'|'empty-quarantined')=>({owner,reservation:r,confirmationRestoreId:r.restoreId,authorizedOwner:true,reauthenticated:true,observation:proof(r,kind)});
        const r=await fresh();
        const valid=args(r,'unclaimed');
        expect(await a.abandon({...valid,reauthenticated:false})).toBe(false);
        expect(await a.abandon({...valid,confirmationRestoreId:randomUUID()})).toBe(false);
        expect(await a.abandon({...valid,owner:{...owner,sessionVersion:2}})).toBe(false);
        expect(await a.abandon({...valid,observation:{...valid.observation,checkedAtMs:Date.now()-120000}})).toBe(false);
        expect(await a.abandon({...valid,observation:{...valid.observation,noSessions:false} as unknown as RestoreAbandonmentObservation})).toBe(false);
        expect(await new PostgresRestoreAbandonment(normal,installation).abandon(valid)).toBe(false); // not operator
        expect(await a.abandon(args(r,'target-absent'))).toBe(false); // not provisioned
        // Use DB timestamp (microseconds) with a later independent observation.
        await new Promise(resolve=>setTimeout(resolve,5));
        expect(await a.abandon(args(r,'unclaimed'))).toBe(true);
        expect(await a.abandon(args(r,'unclaimed'))).toBe(false);
        expect(await rr.claimProvisioning(r)).toBe(false);
        expect(await rr.recordPlanIssued({reservation:r,targetResource:resource,targetDatabase:r.targetDatabase,expiresAt:new Date(Date.now()+60000)})).toBe(false);
        expect(await rr.pendingTarget(r)).toBeNull();
        expect(await rr.reserve({owner,receiptId:r.receiptId,catalogRevision:0,authorizedRestore:true})).toBeNull();
        const [audit]=await admin.$queryRaw<Array<{state:string;notDone:boolean;actor:string;digest:string}>>`SELECT abandonment_kind AS state,
            completed_at IS NULL AS "notDone",abandoned_by AS actor,abandonment_digest AS digest FROM mrnode_control.restore_request WHERE restore_id=${r.restoreId}::uuid`;
        expect(audit).toMatchObject({state:'unclaimed',notDone:true,actor:owner.id});expect(audit.digest).toMatch(/^[a-f0-9]{64}$/);
        await expect(admin.$executeRaw`DELETE FROM mrnode_control.restore_request WHERE restore_id=${r.restoreId}::uuid`).rejects.toThrow();
        await expect(admin.$executeRaw`UPDATE mrnode_control.restore_request SET abandoned_at=NULL WHERE restore_id=${r.restoreId}::uuid`).rejects.toThrow();
        expect(await admin.$queryRaw`SELECT state FROM mrnode_control.restore_pending_status WHERE installation_id=${installation}::uuid`).toEqual([]);
        const [reg]=await admin.$queryRaw<Array<{revision:number;catalog:unknown}>>`SELECT revision,catalog FROM mrnode_control.registry WHERE installation_id=${installation}::uuid`;
        expect(reg).toEqual({revision:0,catalog});
        // A live upload ticket still expires normally; never recycle that receipt.
        expect(await u.issue({owner,catalogRevision:0,receiptId:randomUUID()})).toBeNull();
        await admin.$executeRaw`UPDATE mrnode_control.restore_upload_ticket SET expires_at=clock_timestamp()-interval '1 second' WHERE installation_id=${installation}::uuid`;
        const r2=await fresh();expect(await rr.claimProvisioning(r2)).toBe(true);
        expect(await a.abandon(args(r2,'unclaimed'))).toBe(false);
        expect(await a.abandon({...args(r2,'target-absent'),observation:{...proof(r2,'target-absent'),providerOperationsTerminal:false} as unknown as RestoreAbandonmentObservation})).toBe(false);
        await new Promise(resolve=>setTimeout(resolve,5));
        expect(await a.abandon(args(r2,'empty-quarantined'))).toBe(true);
        expect(await rr.recordPlanIssued({reservation:r2,targetResource:resource,targetDatabase:r2.targetDatabase,expiresAt:new Date(Date.now()+60000)})).toBe(false);
        await admin.$executeRaw`UPDATE mrnode_control.restore_upload_ticket SET expires_at=clock_timestamp()-interval '1 second' WHERE installation_id=${installation}::uuid`;
        const r3=await fresh();expect(await rr.claimProvisioning(r3)).toBe(true);
        expect(await rr.recordPlanIssued({reservation:r3,targetResource:resource,targetDatabase:r3.targetDatabase,expiresAt:new Date(Date.now()+60000)})).toBe(true);
        expect(await a.abandon(args(r3,'empty-quarantined'))).toBe(false); // unpublished proof cannot retire an issued plan
        const issuedProof=():RestoreAbandonmentObservation=>({
            observationId:randomUUID(),checkedAtMs:Date.now(),reservation:r3,kind:'issued-quarantined',targetResource:resource,
            operatorQuiescent:true,providerOperationsTerminal:true,noRuntimeAccess:true,noSessions:true,
            targetPhysicallySeparate:true,restoreRoleClosed:true,runtimeRoleClosed:true,dataPreserved:true,workersStopped:true,
            noRegistryEntry:true,noActivation:true,planExpired:true,outcome:'restored-access-mismatch',
        });
        expect(await a.abandon({...args(r3,'empty-quarantined'),observation:issuedProof()})).toBe(false); // actual DB clock prevents early expiry claim
        expect(await rr.pendingTarget(r3)).not.toBeNull();
        // Only the test fixture advances/shortens the original expiry. Production
        // must wait for its actual expiration and independently observe closure.
        await admin.$executeRaw`UPDATE mrnode_control.restore_request SET plan_expires_at=clock_timestamp()-interval '1 second' WHERE restore_id=${r3.restoreId}::uuid`;
        expect(await a.abandon({...args(r3,'empty-quarantined'),observation:{...issuedProof(),targetResource:'wrong-target'} as RestoreAbandonmentObservation})).toBe(false);
        expect(await a.abandon({...args(r3,'empty-quarantined'),observation:{...issuedProof(),dataPreserved:false} as unknown as RestoreAbandonmentObservation})).toBe(false);
        expect(await a.abandon({...args(r3,'empty-quarantined'),observation:issuedProof()})).toBe(true);
        expect(await rr.pendingTarget(r3)).toBeNull();
        expect(await admin.$queryRaw`SELECT abandonment_reason FROM mrnode_control.restore_request WHERE restore_id=${r3.restoreId}::uuid`).toEqual([{abandonment_reason:'restored-access-mismatch'}]);
        expect(await rr.pendingVerification({owner,catalogRevision:0})).toBeNull();
        await expect(admin.$executeRaw`DELETE FROM mrnode_control.restore_request WHERE restore_id=${r3.restoreId}::uuid`).rejects.toThrow();
        expect(await admin.$queryRaw`SELECT state FROM mrnode_control.restore_pending_status WHERE installation_id=${installation}::uuid`).toEqual([]);
        const [counts]=await admin.$queryRaw<Array<{all:number;abandoned:number;issued:number;completed:number}>>`SELECT count(*)::int AS "all",
            count(abandoned_at)::int AS abandoned,count(plan_issued_at)::int AS issued,count(completed_at)::int AS completed
            FROM mrnode_control.restore_request WHERE installation_id=${installation}::uuid`;
        expect(counts).toEqual({all:3,abandoned:3,issued:1,completed:0});
    }finally{await Promise.allSettled([admin,normal,abandon,upload].map(c=>c.$disconnect()));}
},30000);
