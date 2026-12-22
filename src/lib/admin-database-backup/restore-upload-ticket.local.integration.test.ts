// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it} from 'vitest';
import {PostgresRestoreUploadTickets} from './restore-upload-ticket';

const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const client=(role:string)=>new PrismaClient({datasources:{db:{url:'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control?sslmode=disable&connection_limit=1&connect_timeout=2'}}});
it.runIf(enabled)('uses independent DB to issue/claim one owner upload, denies stale/replayed tickets and never stores raw token',async()=>{
    const admin=client('qaprovision'),one=client('qa_upload'),two=client('qa_upload');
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
        // Fixture clock expiry only, never app operator privilege.
        await admin.$executeRaw`UPDATE mrnode_control.restore_upload_ticket SET expires_at=clock_timestamp()-interval '1 second'
            WHERE installation_id=${installation}::uuid`;
        const expired=await a.issue({owner,catalogRevision:0,receiptId:randomUUID()});
        expect(expired).not.toBeNull();
        const stale=await a.claim(expired!.ticket,owner);expect(stale).not.toBeNull();
        await admin.$executeRaw`UPDATE mrnode_control.registry SET revision=1,catalog=${JSON.stringify({...catalog,revision:1})}::jsonb
            WHERE installation_id=${installation}::uuid`;
        expect(await a.verifyStage(stale!,owner,{receiptId:stale!.receiptId,ciphertextSha256:'b'.repeat(64),archiveBytes:100})).toBe(false);
    }finally{await Promise.allSettled([admin,one,two].map(c=>c.$disconnect()));}
},15000);
