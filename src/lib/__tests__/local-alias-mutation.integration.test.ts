// @vitest-environment node
import bcrypt from 'bcryptjs';
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';

const fixture = vi.hoisted(() => ({
    company: 'synthetic-alias-a', foreign: 'synthetic-alias-b', user: 'synthetic-alias-user',
    token: 'fixture-not-a-key', details: vi.fn(), auth: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({auth: fixture.auth}));
vi.mock('next/cache', () => ({revalidatePath: vi.fn()}));
vi.mock('@/lib/company-access', () => ({
    requireActiveCompanyFullAccess: async () => ({
        success:true,companyId:fixture.company,customsToken:fixture.token,
    }),
}));
vi.mock('@/lib/customs-api', () => ({CustomsService: class {getDeclarationDetails=fixture.details;}}));
vi.mock('@/lib/crypto', () => ({decrypt: async ()=>'fixture-not-a-key'}));

describe.runIf(localAliasMutationGuardEnabled())('linked historical declarations through actual mutation paths', () => {
    const {company, foreign, user, token, details}=fixture;
    const near=new Date('2026-11-15T00:00:00Z'), far=new Date('2026-10-15T00:00:00Z');
    const linkedMrn='26UA120000012365U7', unlinkedMrn='26UA120000012365U8', foreignMrn='26UA120000012365U9';
    let db: typeof import('@/lib/db').db;
    let remove: typeof import('@/lib/deleted-declarations').deleteDeclarationsAndRemember;
    let restore: typeof import('@/actions/deleted-declarations').queueDeletedDeclarationRestores;
    let runRestore: typeof import('@/lib/declaration-restore-operation').executeQueuedDeclarationRestore;

    beforeAll(async () => {
        fixture.auth.mockResolvedValue({user:{id:user,email:'alias-fixture@example.test'}});
        ({db}=await import('@/lib/db'));
        ({deleteDeclarationsAndRemember:remove}=await import('@/lib/deleted-declarations'));
        ({queueDeletedDeclarationRestores:restore}=await import('@/actions/deleted-declarations'));
        ({executeQueuedDeclarationRestore:runRestore}=await import('@/lib/declaration-restore-operation'));
        const ddl=readFileSync('scripts/alias-ledger-prototype/schema.sql','utf8')
            .replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(s=>s && s!=='BEGIN' && s!=='COMMIT');
        await db.$transaction(async tx=>{for(const statement of ddl) await tx.$executeRawUnsafe(statement);});
        await db.company.createMany({data:[
            {id:company,name:'Fixture A',edrpou:'01181091',customsToken:token},
            {id:foreign,name:'Fixture B',edrpou:'01181092'},
        ]});
        await db.user.create({data:{id:user,email:'alias-fixture@example.test',passwordHash:'synthetic',activeCompanyId:company,
            companies:{create:[{companyId:company,role:'MEMBER'},{companyId:foreign,role:'MEMBER'}]}}});
        await db.declaration.createMany({data:[
            {id:'full',companyId:company,date:near,mrn:linkedMrn,customsId:'pair-guid',xmlData:'<ccd/>'},
            {id:'short',companyId:company,date:far,mrn:linkedMrn.toLowerCase(),customsId:' PAIR-GUID '},
            {id:'standalone',companyId:company,date:near,mrn:unlinkedMrn,customsId:'standalone-guid'},
            {id:'another-company',companyId:foreign,date:near,mrn:linkedMrn,customsId:'pair-guid'},
            {id:'foreign-full',companyId:foreign,date:near,mrn:foreignMrn,customsId:'foreign-guid'},
            {id:'foreign-short',companyId:foreign,date:far,mrn:foreignMrn,customsId:' FOREIGN-GUID '},
        ]});
        await db.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES (${company},'full',false,NULL),(${foreign},'foreign-full',false,NULL)`;
        await db.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES (${company},'short',true,'full'),(${foreign},'foreign-short',true,'foreign-full')`;
        await db.backgroundSyncState.create({data:{companyId:company,credentialVersion:'fixture',lastSeenAt:near}});
        await db.backgroundSyncDetail.create({data:{companyId:company,guid:'pair-guid',priorityDay:'2026-11-15',retryAt:near}});
    });
    afterAll(async()=>{
        if(!db)return;
        await db.$executeRaw`DROP TABLE IF EXISTS "DeclarationAliasLedger"`;
        await db.$executeRaw`DROP INDEX IF EXISTS "Declaration_companyId_id_alias_scope_key"`;
        await db.$disconnect();
    });

    it('refuses single and period selections without changing nearby unlinked rows, queue or trash',async()=>{
        expect(await remove(company,user,{id:'short'},1)).toEqual({count:0,found:false,aliasBlocked:true});
        expect(await remove(company,user,{date:{gte:near}})).toEqual({count:0,found:false,aliasBlocked:true});
        expect(await remove(company,user,{id:{in:['short','full','standalone']}},3)).toEqual({count:0,found:false,aliasBlocked:true});
        expect(await db.declaration.count({where:{companyId:company}})).toBe(3);
        expect(await db.backgroundSyncDetail.count({where:{companyId:company}})).toBe(1);
        expect(await db.deletedDeclaration.count({where:{companyId:company}})).toBe(0);
    });

    it('does not carry the link over to another company with the same Customs identifiers',async()=>{
        expect(await remove(foreign,user,{id:'another-company'},1)).toEqual({count:1,found:true});
        expect(await db.declaration.count({where:{companyId:company}})).toBe(3);
        expect(await db.deletedDeclaration.count({where:{companyId:foreign}})).toBe(1);
    });

    it('queues independent restore, but never queues linked markers matched by MRN or GUID',async()=>{
        await db.deletedDeclaration.createMany({data:[
            {id:'marker-linked',companyId:company,mrn:linkedMrn,archiveDate:near,deletedBy:user},
            {id:'marker-guid',companyId:company,mrn:'26UA120000012365UA',customsId:'PAIR-GUID',archiveDate:near,deletedBy:user},
            {id:'marker-independent',companyId:company,mrn:foreignMrn,archiveDate:near,deletedBy:user},
        ]});
        expect(await restore({ids:['marker-linked','marker-guid','marker-independent']})).toMatchObject({success:true,queued:1,alreadyQueued:0});
        expect((await db.declarationRestoreJob.findMany({where:{companyId:company},select:{deletionId:true}})).map(x=>x.deletionId)).toEqual(['marker-independent']);
        expect(details).not.toHaveBeenCalled();
    });

    it('rechecks a previously queued restore before calling Customs and keeps the marker',async()=>{
        const running=await db.declarationRestoreJob.create({data:{
            id:'previously-queued',companyId:company,deletionId:'marker-linked',requestedBy:user,mrn:linkedMrn,
            status:'running',leaseId:'test-lease',leaseUntil:new Date(Date.now()+60_000),
        }});
        expect(await runRestore({...running,leaseId:'test-lease'})).toMatchObject({outcome:'failed',message:expect.stringContaining('пов’язана')});
        expect(details).not.toHaveBeenCalled();
        expect(await db.deletedDeclaration.count({where:{id:'marker-linked'}})).toBe(1);
        expect(await db.declaration.count({where:{companyId:company}})).toBe(3);
    });
    it('rolls back group unlink when a whole-company purge fails, then removes only the approved company',async()=>{
        const actions=await import('@/actions/admin-moderation');
        const opsEmail='andrii@brokerua.com', password='fixture-admin-only-password';
        await db.user.create({data:{id:'alias-admin-fixture',email:opsEmail,role:'ADMIN',passwordHash:await bcrypt.hash(password,4)}});
        await db.company.update({where:{id:foreign},data:{deletedAt:new Date(),isActive:false}});
        fixture.auth.mockResolvedValue({user:{id:'alias-admin-fixture',email:opsEmail}});
        const target={kind:'company',id:foreign} as const;
        const preview=await actions.previewAdminDeletion(target);
        if (!preview.impact) throw new Error('Expected the isolated archived company to be deletable');
        const submission={...preview,password,confirmation:preview.impact.confirmation};
        const groups=async()=>await db.$queryRaw<{companyId:string;count:bigint}[]>`
            SELECT "companyId", count(*) AS count FROM "DeclarationAliasLedger" GROUP BY "companyId" ORDER BY "companyId"
        `;
        await db.$executeRaw`ALTER TABLE "OperationLog" ADD CONSTRAINT "fixture_refuse_purge" CHECK ("operation" <> 'ADMIN_PURGE_COMPANY')`;
        try {
            expect(await actions.executeAdminDeletion(target,submission)).toHaveProperty('error');
            expect(await groups()).toEqual([{companyId:company,count:BigInt(2)},{companyId:foreign,count:BigInt(2)}]);
            expect(await db.declaration.count({where:{companyId:foreign}})).toBe(2);
        } finally { await db.$executeRaw`ALTER TABLE "OperationLog" DROP CONSTRAINT "fixture_refuse_purge"`; }
        expect(await actions.executeAdminDeletion(target,submission)).toEqual({success:true});
        expect(await groups()).toEqual([{companyId:company,count:BigInt(2)}]);
        expect(await db.declaration.count({where:{companyId:foreign}})).toBe(0);
        expect(await db.declaration.count({where:{companyId:company}})).toBe(3);
    });

    it('self-service account deletion keeps a co-owned company and its linked archive',async()=>{
        const account=await import('@/actions/user');
        const solo='synthetic-alias-solo', password='fixture-self-only-password', email='solo-owner@example.test';
        await db.company.create({data:{id:solo,name:'Synthetic solo',edrpou:'01181093'}});
        await db.user.create({data:{id:'solo-owner',email,passwordHash:await bcrypt.hash(password,4),
            companies:{create:[{companyId:solo,role:'OWNER'},{companyId:company,role:'OWNER'}]}}});
        await db.userCompany.updateMany({where:{companyId:company,userId:user},data:{role:'OWNER'}});
        await db.declaration.createMany({data:[
            {id:'solo-full',companyId:solo,date:near,mrn:'26UA120000012365UF',customsId:'solo-guid'},
            {id:'solo-short',companyId:solo,date:far,mrn:'26UA120000012365UF',customsId:' SOLO-GUID '},
        ]});
        await db.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES (${solo},'solo-full',false,NULL)`;
        await db.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES (${solo},'solo-short',true,'solo-full')`;
        fixture.auth.mockResolvedValue({user:{id:'solo-owner',email}});
        const form=new FormData();
        form.set('password',password);form.set('deleteData','true');
        expect(await account.deleteAccount(form)).toEqual({success:true});
        expect(await db.company.count({where:{id:solo}})).toBe(0);
        expect(await db.user.count({where:{email}})).toBe(0);
        expect(await db.$queryRaw`SELECT "companyId",count(*) AS count FROM "DeclarationAliasLedger" GROUP BY "companyId"`)
            .toEqual([{companyId:company,count:BigInt(2)}]);
        expect(await db.declaration.count({where:{companyId:company}})).toBe(3);
    });

});
