// @vitest-environment node
import { readFileSync } from 'node:fs';
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';
import { sampleXml,sampleMrn } from '@/lib/declaration-pdf/fixture.testdata';

const mocks=vi.hoisted(()=>({
    auth: vi.fn(), redirect: vi.fn(), missing: vi.fn(),
}));
vi.mock('server-only',()=>({}));
vi.mock('@/auth',()=>({auth:mocks.auth}));
vi.mock('next/cache',()=>({revalidatePath:vi.fn()}));
vi.mock('next/navigation',()=>({notFound:mocks.missing,redirect:mocks.redirect}));
vi.mock('@/app/dashboard/archive/[id]/page-client',()=>({default:()=>null}));

describe.runIf(localAliasMutationGuardEnabled())('reversible local alias links, PDF and comments',()=>{
    const co='synthetic-link-a', other='synthetic-link-b';
    const canonical='synthetic-link-full', alias='synthetic-link-copy', foreign='synthetic-link-foreign';
    const ids={owner:'synthetic-link-owner',member:'synthetic-link-member',viewer:'synthetic-link-viewer',outsider:'synthetic-link-outsider'};
    const roles={owner:'OWNER',member:'MEMBER',viewer:'VIEWER',outsider:'OWNER'};
    type Actor=keyof typeof ids;
    let db:typeof import('@/lib/db').db;
    let details:typeof import('@/actions/analytics').getDeclarationById;
    let comments:typeof import('@/actions/comments');
    let pdf:typeof import('@/app/api/archive/pdf/[id]/route').GET;
    let page:typeof import('@/app/dashboard/archive/[id]/page').default;
    const use=(actor:Actor)=>mocks.auth.mockResolvedValue({user:{id:ids[actor],email:`${actor}@alias-fixture.test`}});
    async function fetchPdf(id:string){return pdf(new Request('http://localhost/api/archive/pdf/'+id),{params:Promise.resolve({id})});}
    const ddl=()=>readFileSync('prisma/migrations/20261212114000_historical_alias_pilot_empty/migration.sql','utf8')
        .replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(s=>s && s!=='BEGIN' && s!=='COMMIT');
    beforeAll(async()=>{
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED','1');
        vi.stubEnv('MRNODE_PDF_ROLLOUT_ENABLED','1');
        mocks.redirect.mockImplementation((url:string)=>{throw new Error('redirect:'+url);});
        mocks.missing.mockImplementation(()=>{throw new Error('not-found');});
        ({db}=await import('@/lib/db'));
        ({getDeclarationById:details}=await import('@/actions/analytics'));
        comments=await import('@/actions/comments');
        ({GET:pdf}=await import('@/app/api/archive/pdf/[id]/route'));
        ({default:page}=await import('@/app/dashboard/archive/[id]/page'));
        await db.$transaction(async tx=>{for(const command of ddl()) await tx.$executeRawUnsafe(command);});
        await db.company.createMany({data:[
            {id:co,name:'Synthetic link pilot',edrpou:'01912301'},{id:other,name:'Synthetic other',edrpou:'01912302'},
        ]});
        for (const actor of Object.keys(ids) as Actor[]) {
            const companyId=actor==='outsider'?other:co;
            await db.user.create({data:{id:ids[actor],email:`${actor}@alias-fixture.test`,activeCompanyId:companyId,
                companies:{create:{companyId,role:roles[actor]}}}});
        }
        await db.declaration.createMany({data:[
            {id:canonical,companyId:co,mrn:sampleMrn,customsId:'link-guid',status:'CLEARED',xmlData:sampleXml},
            {id:alias,companyId:co,mrn:sampleMrn,customsId:' LINK-GUID ',status:'CLEARED'},
            {id:foreign,companyId:other,mrn:sampleMrn,customsId:'link-guid',status:'CLEARED',xmlData:sampleXml},
        ]});
        await db.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES (${co},${canonical},false,NULL),(${co},${alias},true,${canonical})`;
        await db.declarationComment.createMany({data:[
            {id:'only-on-copy',declarationId:alias,text:'Історичний коментар'},
            {id:'only-on-full',declarationId:canonical,text:'Коментар повної МД'},
            {id:'other-comment',declarationId:foreign,text:'Інша компанія'},
        ]});
    });
    afterAll(async()=>{
        vi.unstubAllEnvs();
        if(db){
            await db.$executeRaw`DROP TABLE IF EXISTS "HistoricalAliasPilotControl"`;
            await db.$executeRaw`DROP TABLE IF EXISTS "DeclarationAliasLedger"`;
            await db.$executeRaw`DROP INDEX IF EXISTS "Declaration_companyId_id_alias_scope_key"`;
            await db.$disconnect();
        }
    });
    it.each(['owner','member','viewer'] as const)('%s reaches the full declaration and actual PDF from an old link',async(actor)=>{
        use(actor);
        expect(await details(alias)).toMatchObject({id:canonical,companyId:co});
        await expect(page({params:Promise.resolve({id:alias})})).rejects.toThrow('redirect:/dashboard/archive/'+canonical);
        const old=await fetchPdf(alias), direct=await fetchPdf(canonical);
        expect(old.status).toBe(200);
        expect(direct.status).toBe(200);
        expect(old.headers.get('content-type')).toBe('application/pdf');
        expect(old.headers.get('cache-control')).toBe('private, no-store');
        expect(old.headers.get('content-disposition')).toBe(direct.headers.get('content-disposition'));
        expect(Buffer.from(await old.arrayBuffer()).subarray(0,5).toString()).toBe('%PDF-');
    });
    it('shows the two sets of comments together, keeps history in place, and enforces write roles',async()=>{
        use('viewer');
        for(const id of [alias,canonical]){
            const r=await comments.getCommentsByDeclarationId(id);
            expect(r).toMatchObject({success:true,canWrite:false,data:expect.arrayContaining([{id:'only-on-copy',text:'Історичний коментар',createdAt:expect.any(Date),updatedAt:expect.any(Date)}])});
            if(r.success)expect(r.data.map(x=>x.id).sort()).toEqual(['only-on-copy','only-on-full']);
        }
        expect(await comments.createComment(canonical,'Не для переглядача')).toMatchObject({success:false});
        expect(await comments.updateComment('only-on-copy','Не для переглядача')).toMatchObject({success:false});
        expect(await comments.deleteComment('only-on-full')).toMatchObject({success:false});
        use('member');
        expect(await comments.updateComment('only-on-copy','Історичний коментар після правки')).toMatchObject({success:true});
        expect(await db.declarationComment.findUnique({where:{id:'only-on-copy'}})).toMatchObject({declarationId:alias});
        expect(await comments.createComment(canonical,'Новий коментар')).toMatchObject({success:true});
        expect(await db.declarationComment.count({where:{declarationId:canonical}})).toBe(2);
    });
    it('does not resolve equal identifiers across companies or reveal comments',async()=>{
        use('outsider');
        expect(await details(alias)).toBeNull();
        expect(await details(canonical)).toBeNull();
        expect(await details(foreign)).toMatchObject({id:foreign,companyId:other});
        expect((await fetchPdf(alias)).status).toBe(404);
        expect((await fetchPdf(foreign)).status).toBe(200);
        expect(await comments.getCommentsByDeclarationId(alias)).toMatchObject({success:false});
        expect(await comments.updateComment('only-on-copy','Не для іншої компанії')).toMatchObject({success:false});
    });
    it('rejects a revoked member on the original link and the full version',async()=>{
        use('member');
        await db.userCompany.updateMany({where:{userId:ids.member,companyId:co},data:{isActive:false}});
        try {
            for(const id of [alias,canonical]){
                expect(await details(id)).toBeNull();
                await expect(page({params:Promise.resolve({id})})).rejects.toThrow('not-found');
                expect((await fetchPdf(id)).status).toBe(404);
                expect(await comments.getCommentsByDeclarationId(id)).toMatchObject({success:false});
            }
            expect(await comments.deleteComment('only-on-copy')).toMatchObject({success:false});
        } finally {
            await db.userCompany.updateMany({where:{userId:ids.member,companyId:co},data:{isActive:true}});
        }
    });
    it('requires both release gates and current owner approval; stops reads without unprotecting linked records',async()=>{
        const env={
            MRNODE_LOCAL_ALIAS_MUTATION_GUARD:'0',
            MRNODE_HISTORICAL_ALIAS_LEDGER_READY:'1',
            MRNODE_HISTORICAL_ALIAS_PILOT:'1',
            MRNODE_HISTORICAL_ALIAS_COMPANY_CODE:'01912301',
            MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL:new Date(Math.floor(Date.now()/1000)*1000+3_600_000).toISOString().replace('.000Z','Z'),
        };
        for(const [key,value] of Object.entries(env))vi.stubEnv(key,value);
        use('owner');
        try {
            expect(await details(alias)).toMatchObject({id:alias});
            await db.$executeRaw`INSERT INTO "HistoricalAliasPilotControl"
                ("companyId","ownerUserId","expiresAt","pairCount") VALUES (${co},${ids.owner},${env.MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL}::timestamptz,1)`;
            expect(await details(alias)).toMatchObject({id:canonical});
            expect((await fetchPdf(alias)).status).toBe(200);
            expect(await comments.getCommentsByDeclarationId(alias)).toMatchObject({success:true,data:expect.arrayContaining([expect.objectContaining({id:'only-on-full'})])});
            use('member');
            expect(await details(alias)).toMatchObject({id:alias});
            expect((await fetchPdf(alias)).status).toBe(422);
            const separate=await comments.getCommentsByDeclarationId(alias);
            if(!separate.success)throw Error('authorized legacy comment read failed');
            expect(separate.data.map(x=>x.id)).toEqual(['only-on-copy']);
            use('owner');
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_COMPANY_CODE','01912302');
            expect(await details(alias)).toMatchObject({id:alias});
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_COMPANY_CODE',env.MRNODE_HISTORICAL_ALIAS_COMPANY_CODE);
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL','2025-01-01T00:00:00Z');
            expect(await details(alias)).toMatchObject({id:alias});
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL',env.MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL);
            await db.$executeRaw`UPDATE "HistoricalAliasPilotControl" SET "pairCount"=2 WHERE id='current'`;
            expect(await details(alias)).toMatchObject({id:alias});
            await db.$executeRaw`UPDATE "HistoricalAliasPilotControl" SET "pairCount"=1,"stoppedAt"=CURRENT_TIMESTAMP WHERE id='current'`;
            expect(await details(alias)).toMatchObject({id:alias});
            const {deleteDeclarationsAndRemember}=await import('@/lib/deleted-declarations');
            expect(await deleteDeclarationsAndRemember(co,ids.owner,{id:alias},1)).toMatchObject({found:false,aliasBlocked:true});
            expect(await db.declaration.count({where:{companyId:co}})).toBe(2);
        } finally {
            vi.stubEnv('MRNODE_LOCAL_ALIAS_MUTATION_GUARD','1');
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_LEDGER_READY',undefined);
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_PILOT',undefined);
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_COMPANY_CODE',undefined);
            vi.stubEnv('MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL',undefined);
        }
    });
    it('rollback restores original links and original comment placement',async()=>{
        use('owner');
        await db.$transaction(async tx=>{
            await tx.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId"=${co} AND "isAlias"`;
            await tx.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId"=${co} AND NOT "isAlias"`;
        });
        expect(await details(alias)).toMatchObject({id:alias,companyId:co});
        expect((await fetchPdf(alias)).status).toBe(422);
        expect((await fetchPdf(canonical)).status).toBe(200);
        const r=await comments.getCommentsByDeclarationId(alias);
        if(!r.success)throw Error('old comments unreachable');
        expect(r.data.map(x=>x.id)).toEqual(['only-on-copy']);
        expect(await db.declaration.count({where:{companyId:co}})).toBe(2);
    });
});
