// @vitest-environment node
import {randomUUID,randomBytes,generateKeyPairSync,sign} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it} from 'vitest';
import {createOfflineOwnerGateway} from './offline-owner-gateway';
import {PostgresControlRegistry} from './control-registry';
import {PostgresOfflineOwnerRecovery,ownerRecoveryBytes,ownerRecoveryIssueBytes,ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
it.runIf(enabled)('offline owner proof remains independent of application DB, purpose-bound and one-time',async()=>{
    const url=(role:string)=>'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control';
    const admin=new PrismaClient({datasources:{db:{url:url('qaprovision')}}}),gateway=new PrismaClient({datasources:{db:{url:url('qa_offline_owner')}}});
    const id=randomUUID(),owner='fixture-owner',keys=generateKeyPairSync('ed25519'),wrong=generateKeyPairSync('ed25519');
    const registry=new PostgresOfflineOwnerRecovery(gateway,id,owner);
    try{
        const catalog={revision:0,activeDatabaseId:'fictional',entries:[{id:'fictional',label:'Synthetic unavailable application',state:'active',revision:0,managed:true,retentionHold:false}]};
        await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${id}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        const publicKey=keys.publicKey.export({type:'spki',format:'pem'}).toString();
        await admin.$executeRaw`INSERT INTO mrnode_control.owner_recovery_identity(installation_id,owner_id,key_fingerprint,public_key,generation)
            VALUES(${id}::uuid,${owner},${ownerRecoveryKeyFingerprint(keys.publicKey)},${publicKey},1)`;
        const req={installationId:id,purpose:'inspect' as const,receiptId:null,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
        expect(await registry.issue(req,sign(null,ownerRecoveryIssueBytes(req),wrong.privateKey).toString('base64'))).toBeNull();
        const requestSignature=sign(null,ownerRecoveryIssueBytes(req),keys.privateKey).toString('base64');
        const challenge=await registry.issue(req,requestSignature);expect(challenge).not.toBeNull();
        expect(await registry.issue(req,requestSignature)).toBeNull();
        const signature=sign(null,ownerRecoveryBytes(challenge!),keys.privateKey).toString('base64');
        expect(await registry.consume({...challenge,purpose:'prepare-isolated'},signature)).toBeNull();
        expect(await registry.consume({...challenge,purpose:'delete'},signature)).toBeNull();
        expect(await registry.consume(challenge,sign(null,ownerRecoveryBytes(challenge!),wrong.privateKey).toString('base64'))).toBeNull();
        const results=await Promise.all([registry.consume(challenge,signature),registry.consume(challenge,signature)]);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(await registry.consume(challenge,signature)).toBeNull();
        await expect(gateway.$executeRaw`UPDATE mrnode_control.owner_recovery_identity SET generation=2 WHERE installation_id=${id}::uuid`).rejects.toThrow();
        const next={...req,nonce:randomBytes(32).toString('hex'),purpose:'prepare-isolated' as const,receiptId:randomUUID(),requestedAt:Date.now()};
        const prepared=await registry.issue(next,sign(null,ownerRecoveryIssueBytes(next),keys.privateKey).toString('base64'));expect(prepared).not.toBeNull();
        await admin.$executeRaw`UPDATE mrnode_control.owner_recovery_identity SET generation=2 WHERE installation_id=${id}::uuid`;
        expect(await registry.consume(prepared,sign(null,ownerRecoveryBytes(prepared!),keys.privateKey).toString('base64'))).toBeNull();
        const handle=createOfflineOwnerGateway({auth:registry,registry:new PostgresControlRegistry(gateway,id)});
        const req2={...req,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
        const http=(path:string,body:unknown)=>handle(new Request('https://independent.fixture.invalid/internal/mrnode/offline-owner/'+path,{
            method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
        }));
        const issued=await http('challenge',{request:req2,signature:sign(null,ownerRecoveryIssueBytes(req2),keys.privateKey).toString('base64')});
        expect(issued.status).toBe(200);
        const challenge2=await issued.json();
        const proof={challenge:challenge2,signature:sign(null,ownerRecoveryBytes(challenge2),keys.privateKey).toString('base64')};
        const confirmed=await http('authorize',proof);
        expect(confirmed.status).toBe(200);
        expect(await confirmed.json()).toMatchObject({status:'confirmed',activeDatabaseId:'fictional',databases:[{id:'fictional',state:'active'}]});
        expect((await http('authorize',proof)).status).toBe(403);
        // Broken or unfinished switch must still allow independent inspection,
        // but not new isolated preparation while the prior effect is unknown.
        const operationId=randomUUID(),nextCatalog={...catalog,entries:[...catalog.entries,{id:'restored',label:'Synthetic target',state:'restored',revision:0,managed:true,retentionHold:false}]};
        await admin.$executeRaw`UPDATE mrnode_control.registry SET revision=1,catalog=${JSON.stringify(nextCatalog)}::jsonb,operation_id=${operationId}::uuid,
            operation=${JSON.stringify({phase:'needs-recovery',originalId:'fictional',targetId:'restored',activeId:'fictional',revision:1,expectedWorkerCount:0})}::jsonb WHERE installation_id=${id}::uuid`;
        const urgent={...req,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
        const check=await registry.issue(urgent,sign(null,ownerRecoveryIssueBytes(urgent),keys.privateKey).toString('base64'));
        expect(check).not.toBeNull();
        const urgentResult=await http('authorize',{challenge:check,signature:sign(null,ownerRecoveryBytes(check!),keys.privateKey).toString('base64')});
        expect(await urgentResult.json()).toMatchObject({status:'confirmed',operation:'needs-recovery'});
        const blocked={...urgent,purpose:'prepare-isolated' as const,receiptId:randomUUID(),nonce:randomBytes(32).toString('hex')};
        expect(await registry.issue(blocked,sign(null,ownerRecoveryIssueBytes(blocked),keys.privateKey).toString('base64'))).toBeNull();
    }finally{await Promise.allSettled([admin.$disconnect(),gateway.$disconnect()]);}
},15000);
