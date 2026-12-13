// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { conflictsWithLocalAliasRestore, touchesLocalAliasGroup, localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';

vi.mock('server-only',()=>({}));
const previewAuth = vi.hoisted(() => vi.fn());
vi.mock('@/auth', () => ({ auth: previewAuth }));
const {run}=createRequire(import.meta.url)('../../../scripts/alias-ledger-prototype/guarded-activation.cjs');

describe.runIf(localAliasMutationGuardEnabled())('owner-scoped activation with separate review and stop',()=>{
    const companyId='pilot-guard-synth',operatorId='pilot-guard-operator',ownerId='pilot-guard-owner';
    const scope={companyId,operatorId,ownerId,expectedPairs:1};
    const key=randomBytes(32);
    const mrn='00UA000000000000XY',guid='fixture-guard-guid';
    const original='<ccd><MRN>'+mrn+'</MRN><ccd_proc><proc_name>Завершення митного оформлення</proc_name><pr_date>20261110T120000</pr_date></ccd_proc><ccd_status>R</ccd_status></ccd>';
    const sampleDate=new Date('2026-11-10T12:00:00Z');
    const env={...process.env,MRNODE_HISTORICAL_ALIAS_COMPANY_CODE:'00912322',MRNODE_HISTORICAL_ALIAS_PILOT:'1',
        MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL:new Date(Math.floor(Date.now()/1000)*1000+3_600_000).toISOString().replace('.000Z','Z')};
    let closeDueHistoricalAliasPilot:typeof import('@/lib/historical-alias-expiry').closeDueHistoricalAliasPilot;
    let db:typeof import('@/lib/db').db;
    let inspect:typeof import('@/lib/customs-completion').inspectStoredCompletion;
    const execute=(mode:string,review?:unknown,override?:Partial<typeof scope>,withEnv=env)=>run(db,inspect,{...scope,...override},mode,{key,env:withEnv,review});
    const counts=async()=>{
        const [x]=await db.$queryRaw<{links:number;control:number;events:number}[]>`
            SELECT (SELECT count(*)::int FROM "DeclarationAliasLedger") AS links,
                   (SELECT count(*)::int FROM "HistoricalAliasPilotControl") AS control,
                   (SELECT count(*)::int FROM "OperationLog" WHERE "operation" LIKE 'HISTORICAL_ALIAS_PILOT_%') AS events
        `;
        return x;
    };
    beforeAll(async()=>{
        ({db}=await import('@/lib/db'));
        ({closeDueHistoricalAliasPilot}=await import('@/lib/historical-alias-expiry'));
        ({inspectStoredCompletion:inspect}=await import('@/lib/customs-completion'));
        const migrations=['20261212114000_historical_alias_pilot_empty','20261212190000_historical_alias_pilot_close'];
        for (const migration of migrations) {
            const ddl=readFileSync(`prisma/migrations/${migration}/migration.sql`,'utf8').replace(/^--.*$/gm,'');
            const statements=ddl.split(/(CREATE FUNCTION[\s\S]+?\$close\$;)/)
                .flatMap(s=>s.startsWith('CREATE FUNCTION')?[s]:s.split(';'))
                .map(s=>s.trim()).filter(s=>s&&s!=='BEGIN'&&s!=='COMMIT');
            await db.$transaction(async tx=>{for(const stmt of statements)await tx.$executeRawUnsafe(stmt);});
        }
        await db.company.create({data:{id:companyId,name:'Synthetic company',edrpou:'00912322'}});
        await db.user.createMany({data:[
            {id:operatorId,email:'andrii@brokerua.com',role:'BROKER'},
            {id:'pilot-other-admin',email:'pilot-other-admin@example.test',role:'ADMIN'},
            {id:ownerId,email:'pilot-owner@example.test'},
        ]});
        await db.userCompany.create({data:{userId:ownerId,companyId,role:'OWNER'}});
        await db.declaration.create({data:{id:'pilot-full',companyId,mrn,customsId:guid,date:sampleDate,status:'CLEARED',xmlData:original,
            summary:{create:{declarationType:'ІМ / 40 / ДЕ',customsCompletedAt:sampleDate}}}});
        await db.declaration.create({data:{id:'pilot-short',companyId,mrn,customsId:' FIXTURE-GUARD-GUID ',date:sampleDate,status:'CLEARED',
            xmlData:JSON.stringify({data60_1:{guid,MRN:mrn}}),summary:{create:{declarationType:'ІМ 40 ДЕ'}}}});
    });
    afterAll(async()=>{
        if(!db)return;
        await db.$executeRaw`DROP FUNCTION IF EXISTS mrnode_close_historical_alias_pilot(text, boolean)`;
        await db.$executeRaw`DROP TABLE IF EXISTS "HistoricalAliasPilotControl"`;
        await db.$executeRaw`DROP TABLE IF EXISTS "DeclarationAliasLedger"`;
        await db.$executeRaw`DROP INDEX IF EXISTS "Declaration_companyId_id_alias_scope_key"`;
        await db.$disconnect();
    });
    it('fails closed for the wrong company, non-admin, bad window or changed count',async()=>{
        expect(await execute('preview',undefined,{operatorId:ownerId})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await execute('preview',undefined,{operatorId:'pilot-other-admin'})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await execute('preview',undefined,{expectedPairs:2})).toEqual({ok:false,reason:'candidate-count-changed'});
        expect(await execute('preview',undefined,undefined,{...env,MRNODE_HISTORICAL_ALIAS_COMPANY_CODE:'00912323'})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await execute('preview',undefined,undefined,{...env,MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL:'2032-12-10T12:00:00Z'})).toEqual({ok:false,reason:'not-armed-or-invalid-window'});
        expect(await counts()).toEqual({links:0,control:0,events:0});
    });
    it('runs the real operator shell in preview mode without writing or leaking records',()=>{
        const output=execFileSync('bash',[
            'scripts/alias-ledger-prototype/guarded-activation.sh','--action=preview',
            '--company-id='+companyId,'--owner-id='+ownerId,'--operator-id='+operatorId,'--expected-pairs=1',
        ],{env:{...env,MRNODE_HISTORICAL_ALIAS_OPERATOR_SECRET:key.toString('hex')},encoding:'utf8',timeout:20_000}).trim();
        expect(JSON.parse(output)).toMatchObject({ok:true,digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(output).not.toContain(key.toString('hex'));
        expect(output).not.toMatch(/pilot-full|pilot-short|00UA00|pilot-guard-owner/);
    },30_000);
    it('models duplicates only for the exact live owner, without writing or blocking archive actions',async()=>{
        const {getOwnerDuplicatePreview}=await import('@/lib/owner-duplicate-preview');
        vi.stubEnv('MRNODE_DUPLICATE_PREVIEW_COMPANY_CODE','00912322');
        vi.stubEnv('MRNODE_DUPLICATE_PREVIEW_OWNER_ID',ownerId);
        vi.stubEnv('MRNODE_DUPLICATE_PREVIEW_UNTIL',env.MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL);
        try {
            previewAuth.mockResolvedValue({user:{id:operatorId}});
            expect(await getOwnerDuplicatePreview()).toEqual({kind:'hidden'});
            previewAuth.mockResolvedValue({user:{id:ownerId}});
            expect(await getOwnerDuplicatePreview()).toMatchObject({kind:'ready',candidates:1,eligible:1,archiveBefore:2,archiveAfter:1,customsSame:true,invoiceSame:true});
            expect(await counts()).toEqual({links:0,control:0,events:0});
            expect(await touchesLocalAliasGroup(db,companyId,['pilot-short'])).toBe(false);
            expect(await conflictsWithLocalAliasRestore(db,companyId,{mrn,customsId:guid})).toBe(false);
            await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{role:'MEMBER'}});
            try {expect(await getOwnerDuplicatePreview()).toEqual({kind:'hidden'});}
            finally {await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{role:'OWNER'}});}
            vi.stubEnv('MRNODE_DUPLICATE_PREVIEW_COMPANY_CODE','00912323');
            expect(await getOwnerDuplicatePreview()).toEqual({kind:'hidden'});
            vi.stubEnv('MRNODE_DUPLICATE_PREVIEW_COMPANY_CODE','00912322');
            vi.stubEnv('MRNODE_DUPLICATE_PREVIEW_UNTIL','2020-01-01T00:00:00Z');
            expect(await getOwnerDuplicatePreview()).toEqual({kind:'hidden'});
            expect(await counts()).toEqual({links:0,control:0,events:0});
        } finally {
            vi.unstubAllEnvs();
            previewAuth.mockReset();
        }
    });
    it('binds approval to exact evidence and freshly rechecks owner permission',async()=>{
        const preview=await execute('preview');
        expect(preview).toMatchObject({ok:true,expiresMs:expect.any(Number),digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(JSON.stringify(preview)).not.toMatch(/pilot-full|pilot-short|FIXTURE-GUARD-GUID|00UA0|pilot-guard-owner/);
        expect(await execute('activate',{...preview,expiresMs:Date.now()-1})).toEqual({ok:false,reason:'invalid-review'});
        await db.user.update({where:{id:operatorId},data:{email:'pilot-former-admin@example.test',role:'ADMIN'}});
        try {expect(await execute('activate',preview)).toEqual({ok:false,reason:'scope-or-role-denied'});}
        finally{await db.user.update({where:{id:operatorId},data:{email:'andrii@brokerua.com',role:'BROKER'}});}
        await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{role:'MEMBER'}});
        try {expect(await execute('activate',preview)).toEqual({ok:false,reason:'scope-or-role-denied'});}
        finally{await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{role:'OWNER'}});}
        await db.declaration.update({where:{id:'pilot-full'},data:{xmlData:original.replace('</ccd>','<ccd_54_01>Інший вміст</ccd_54_01></ccd>')}});
        expect(await execute('activate',preview)).toEqual({ok:false,reason:'preview-drift'});
        expect(await counts()).toEqual({links:0,control:0,events:0});
    });
    it('rolls back atomically on audit failure; stop detaches links without modifying the archive',async()=>{
        const preview=await execute('preview');
        await db.$executeRaw`ALTER TABLE "OperationLog" ADD CONSTRAINT "guard_synth_refuse_start" CHECK ("operation" <> 'HISTORICAL_ALIAS_PILOT_START')`;
        try{
            await expect(execute('activate',preview)).rejects.toThrow();
            expect(await counts()).toEqual({links:0,control:0,events:0});
        } finally { await db.$executeRaw`ALTER TABLE "OperationLog" DROP CONSTRAINT "guard_synth_refuse_start"`; }
        expect(await execute('activate',preview)).toEqual({ok:true,activated:true,pairs:1});
        expect(await counts()).toEqual({links:2,control:1,events:1});
        expect(await execute('activate',preview)).toEqual({ok:false,reason:'control-exists'});
        expect(await closeDueHistoricalAliasPilot()).toBeNull();
        expect(await execute('stop',undefined,{operatorId:ownerId})).toEqual({ok:false,reason:'scope-or-role-denied'});
        expect(await touchesLocalAliasGroup(db,companyId,['pilot-short'])).toBe(true);
        expect(await conflictsWithLocalAliasRestore(db,companyId,{mrn,customsId:guid})).toBe(true);

        await db.$executeRaw`ALTER TABLE "OperationLog" ADD CONSTRAINT "guard_synth_refuse_stop" CHECK ("operation" <> 'HISTORICAL_ALIAS_PILOT_STOP')`;
        try {
            await expect(execute('stop')).rejects.toThrow();
            expect(await counts()).toEqual({links:2,control:1,events:1});
        } finally { await db.$executeRaw`ALTER TABLE "OperationLog" DROP CONSTRAINT "guard_synth_refuse_stop"`; }

        const before=await db.declaration.findMany({where:{companyId},orderBy:{id:'asc'},include:{summary:true}});
        await db.declarationComment.create({data:{id:'pilot-comment',declarationId:'pilot-short',text:'Synthetic comment'}});
        expect(await execute('stop',undefined,undefined,{...env,MRNODE_HISTORICAL_ALIAS_PILOT:'0'})).toEqual({ok:true,stopped:true,pairs:1});
        expect(await counts()).toEqual({links:0,control:1,events:2});
        expect(await db.declaration.findMany({where:{companyId},orderBy:{id:'asc'},include:{summary:true}})).toEqual(before);
        expect(await db.declarationComment.count({where:{id:'pilot-comment'}})).toBe(1);
        expect(await touchesLocalAliasGroup(db,companyId,['pilot-short'])).toBe(false);
        expect(await conflictsWithLocalAliasRestore(db,companyId,{mrn,customsId:guid})).toBe(false);
        expect(await execute('stop')).toEqual({ok:false,reason:'not-active'});
        expect(await execute('preview')).toEqual({ok:false,reason:'control-exists'});
    });
    const resetAndStart=async()=>{
        await db.$executeRaw`DELETE FROM "HistoricalAliasPilotControl" WHERE id='current' AND "endReason" IS NOT NULL`;
        await db.declarationComment.deleteMany({where:{id:'pilot-comment'}});
        const preview=await execute('preview');
        expect(await execute('activate',preview)).toEqual({ok:true,activated:true,pairs:1});
    };
    const receipt=async()=>(await db.$queryRaw<{endReason:string;pairCount:number}[]>`
        SELECT "endReason","pairCount" FROM "HistoricalAliasPilotControl" WHERE id='current'
    `)[0];
    it('automatically closes after expiry, with one receipt across concurrent workers',async()=>{
        await resetAndStart();
        await db.$executeRaw`UPDATE "HistoricalAliasPilotControl"
            SET "approvedAt"=CURRENT_TIMESTAMP-interval '2 hours',
                "expiresAt"=CURRENT_TIMESTAMP-interval '1 hour' WHERE id='current'`;
        expect(await Promise.all([closeDueHistoricalAliasPilot(),closeDueHistoricalAliasPilot()])).toEqual(expect.arrayContaining([1,null]));
        expect(await receipt()).toEqual({endReason:'expired',pairCount:1});
        expect(await closeDueHistoricalAliasPilot()).toBeNull();
        expect(await db.declaration.count({where:{companyId}})).toBe(2);
        expect(await conflictsWithLocalAliasRestore(db,companyId,{mrn,customsId:guid})).toBe(false);
    });
    it('refuses unexpected foreign links in the ledger, then retries without changing declarations',async()=>{
        await resetAndStart();
        const foreign='pilot-unrelated-company';
        await db.company.create({data:{id:foreign,name:'Unrelated synthetic company',edrpou:'00912323'}});
        await db.declaration.create({data:{id:'pilot-unrelated-record',companyId:foreign,mrn,date:sampleDate,status:'CLEARED'}});
        await db.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias")
            VALUES (${foreign},'pilot-unrelated-record',false)`;
        await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{isActive:false}});
        try {
            await expect(closeDueHistoricalAliasPilot()).rejects.toThrow();
            expect(await receipt()).toEqual({endReason:null,pairCount:1});
            expect((await counts()).links).toBe(3);
        } finally {
            await db.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId"=${foreign}`;
        }
        expect(await closeDueHistoricalAliasPilot()).toBe(1);
        expect(await receipt()).toEqual({endReason:'owner-access-ended',pairCount:1});
        expect(await db.declaration.count({where:{companyId:foreign}})).toBe(1);
        await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{isActive:true}});
    });
    it('rehearses a permanent legacy address without preserving the short row or broadening access',async()=>{
        const load=createRequire(import.meta.url);
        const {resolvePermanentLink}=load('../../../scripts/alias-ledger-prototype/permanent-link-rehearsal.cjs');
        const ddl=readFileSync('scripts/alias-ledger-prototype/permanent-link-rehearsal.sql','utf8')
            .replace(/^--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean);
        const clean=async()=>{
            await db.$executeRaw`DROP TABLE IF EXISTS "PermanentDeclarationLinkRehearsal"`;
            await db.$executeRaw`DROP INDEX IF EXISTS "Declaration_companyId_id_permanent_rehearsal_key"`;
        };
        try {
            await db.$transaction(async tx=>{for(const stmt of ddl)await tx.$executeRawUnsafe(stmt);});
            const user={id:ownerId,email:'pilot-owner@example.test'};
            const old='rehearsal-short', keep='rehearsal-full';
            await db.declaration.createMany({data:[{id:old,companyId},{id:keep,companyId}]});
            await expect(db.$executeRaw`INSERT INTO "PermanentDeclarationLinkRehearsal" VALUES
                ('foreign-old','pilot-unrelated-company',${keep})`).rejects.toThrow();
            await db.$executeRaw`INSERT INTO "PermanentDeclarationLinkRehearsal" VALUES (${old},${companyId},${keep})`;
            expect(await resolvePermanentLink(db,old,user)).toBeNull();
            await db.declaration.delete({where:{id:old}});
            expect(await resolvePermanentLink(db,old,user)).toEqual({id:keep,companyId});
            expect(await resolvePermanentLink(db,old,{id:operatorId,email:'andrii@brokerua.com'})).toBeNull();
            expect(await resolvePermanentLink(db,old,{...user,email:'mismatched@example.test'})).toBeNull();
            await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{isActive:false}});
            try {expect(await resolvePermanentLink(db,old,user)).toBeNull();}
            finally {await db.userCompany.updateMany({where:{companyId,userId:ownerId},data:{isActive:true}});}
            await db.declaration.delete({where:{id:keep}});
            expect(await resolvePermanentLink(db,old,user)).toBeNull();
            expect(await db.$queryRaw`SELECT "oldId" FROM "PermanentDeclarationLinkRehearsal"`).toEqual([]);
        } finally { await clean(); await db.declaration.deleteMany({where:{id:{in:["rehearsal-short","rehearsal-full"]},companyId}}); }
    });
    it('rehearses removing only the short copy without creating a deletion marker or requesting Customs',async()=>{
        const load=createRequire(import.meta.url);
        const {inspectInTransaction}=load('../../../scripts/dry-run-declaration-aliases.cjs');
        const {planRelations}=load('../../../scripts/alias-ledger-prototype/consolidation-relations.cjs');
        const {resolveDeclarationIdentity}=await import('@/lib/declaration-identity');
        const options={companyId,max:2,countRelations:true};
        const summarize=()=>db.$transaction(async tx=>{
            await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            return inspectInTransaction(tx,inspect,options);
        });
        const report=await summarize();
        expect(report.relations).toMatchObject({checked:1,ready:1,archiveDateOnly:0,shortWithComments:0});
        expect(JSON.stringify(report)).not.toMatch(/pilot-full|pilot-short|00UA00|fixture-guard-guid/);
        await db.declaration.update({where:{id:'pilot-short'},data:{date:new Date('2026-11-09T12:00:00Z')}});
        try {
            expect((await summarize()).relations).toMatchObject({checked:1,ready:0,archiveDateOnly:1});
            await db.declarationComment.create({data:{id:'cleanup-test-comment',declarationId:'pilot-short',text:'Keep this comment'}});
            const blocked=await summarize();
            expect(blocked.relations).toMatchObject({checked:1,ready:0,archiveDateOnly:0,shortWithComments:1});
            expect(JSON.stringify(blocked)).not.toContain('Keep this comment');
        } finally {
            await db.declarationComment.deleteMany({where:{id:'cleanup-test-comment'}});
            await db.declaration.update({where:{id:'pilot-short'},data:{date:sampleDate}});
        }
        const rollback=new Error('roll back rehearsal');
        await expect(db.$transaction(async tx=>{
            const detected:string[]=[];
            const model=await inspectInTransaction(tx,inspect,{companyId,max:2},
                (pair:{short:{id:string};full:{id:string}})=>detected.push(pair.short.id,pair.full.id));
            expect(model.counts.eligible).toBe(1);
            expect(detected).toEqual(['pilot-short','pilot-full']);
            const include={summary:true,hsCodes:true,comments:true};
            const short=await tx.declaration.findFirstOrThrow({where:{id:detected[0],companyId},include});
            const full=await tx.declaration.findFirstOrThrow({where:{id:detected[1],companyId},include});
            expect(planRelations(short,full)).toMatchObject({eligible:true,commentsToRepoint:0,codesNotOnFull:0});
            expect(await tx.declaration.deleteMany({where:{id:short.id,companyId,updatedAt:short.updatedAt}})).toEqual({count:1});
            expect(await tx.declaration.findMany({where:{companyId},include})).toEqual([full]);
            expect(await tx.deletedDeclaration.count({where:{companyId}})).toBe(0);
            expect(await resolveDeclarationIdentity(tx,companyId,{customsId:' FIXTURE-GUARD-GUID ',mrn}))
                .toMatchObject({kind:'existing',match:{id:full.id}});
            expect(inspect(full.xmlData).completedAt).toEqual(sampleDate);
            throw rollback;
        })).rejects.toBe(rollback);
        expect(await db.declaration.count({where:{companyId}})).toBe(2);
        expect(await db.declarationSummary.count({where:{declarationId:'pilot-short'}})).toBe(1);
    });
    it('checks and removes short, EE, and identical copies together, rolling back on audit failure',async()=>{
        const {runJointCleanup}=createRequire(import.meta.url)('../../../scripts/alias-ledger-prototype/joint-cleanup.cjs');
        const createPair=async(tag:string, number:string, isEe:boolean)=>{
            const detail=original.replaceAll(mrn,number);
            const declarationType=isEe?'ІМ / / ЕЕ':'ІМ / 40 / ДЕ';
            const canonical={status:'CLEARED',companyId,mrn:number,customsId:tag,date:sampleDate};
            await db.declaration.create({data:{...canonical,id:tag+'-keep',xmlData:isEe?detail.replace('Завершення митного оформлення','Інша подія'):detail,
                summary:{create:{declarationType,customsCompletedAt:isEe?null:sampleDate}}}});
            await db.declaration.create({data:{...canonical,id:tag+'-drop',xmlData:isEe?JSON.stringify({data60_1:{guid:tag,MRN:number}}):detail,
                summary:{create:{declarationType:isEe?'ІМ ЕЕ':declarationType,customsCompletedAt:isEe?null:sampleDate}}}});
        };
        const vehicle='SYNTHETIC-999';
        const fullBefore=await db.declaration.findUniqueOrThrow({where:{id:'pilot-full'},include:{summary:true}});
        const shortBefore=await db.declarationSummary.findUniqueOrThrow({where:{declarationId:'pilot-short'}});
        const fullWithList=JSON.stringify({data61_1:original,data60_1:{guid,MRN:mrn,trn_all:vehicle}});
        await db.declaration.update({where:{id:'pilot-full'},data:{xmlData:fullWithList,summary:{update:{transportDetails:'Detailed format'}}}});
        await db.declarationSummary.update({where:{declarationId:'pilot-short'},data:{transportDetails:vehicle}});
        await createPair('ee-cleanup','00UA000000000000XA',true);
        await createPair('full-cleanup','00UA000000000000XB',false);
        const selected={code:'00912322',ownerId,operatorId,expected:{short:1,ee:1,identical:1}};
        const run=(mode='preview',approval?:unknown)=>runJointCleanup(db,inspect,selected,mode,approval);
        try{
            const preview=await run();
            expect(preview).toMatchObject({counts:{short:1,ee:1,identical:1},digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
            expect(JSON.stringify(preview)).not.toMatch(/pilot-short|ee-cleanup|full-cleanup|00UA0/);
            const approval={digest:preview.digest,backupAt:Date.now()};
            await db.declaration.update({where:{id:'pilot-full'},data:{xmlData:fullWithList.replace(vehicle,'DIFFERENT-999')}});
            try{await expect(run()).rejects.toThrow('unverified-pair');}
            finally{await db.declaration.update({where:{id:'pilot-full'},data:{xmlData:fullWithList,updatedAt:fullBefore.updatedAt}});}
            approval.digest=(await run()).digest;
            await expect(run('apply',{...approval,digest:'a'.repeat(64)})).rejects.toThrow('preview-changed');
            await db.$executeRaw`ALTER TABLE "OperationLog" ADD CONSTRAINT "guard_synth_refuse_cleanup" CHECK ("operation" <> 'HISTORICAL_DUPLICATE_SHORT_CLEANUP')`;
            try{
                await expect(run('apply',approval)).rejects.toThrow();
                expect(await db.declaration.count({where:{companyId}})).toBe(6);
            }finally{await db.$executeRaw`ALTER TABLE "OperationLog" DROP CONSTRAINT "guard_synth_refuse_cleanup"`;}
            // The integration fixture rolls back the synthetic run to preserve the other tests.
            const stop=new Error('fixture rollback');
            const harness={$transaction:(fn:Parameters<typeof db.$transaction>[0])=>db.$transaction(async tx=>{
                const result=await (fn as unknown as (x:typeof tx)=>Promise<unknown>)(tx);
                expect(result).toMatchObject({removed:3,survivors:3});
                expect(await tx.declaration.count({where:{companyId}})).toBe(3);
                expect(await tx.deletedDeclaration.count({where:{companyId}})).toBe(0);
                expect(await tx.declaration.count({where:{id:{in:['pilot-full','ee-cleanup-keep']}}})).toBe(2);
                throw stop;
            })};
            await expect(runJointCleanup(harness,inspect,selected,'apply',approval)).rejects.toBe(stop);
            expect(await db.declaration.count({where:{companyId}})).toBe(6);
        }finally{
            await db.declaration.deleteMany({where:{companyId,id:{in:['ee-cleanup-keep','ee-cleanup-drop','full-cleanup-keep','full-cleanup-drop']}}});
            await db.declaration.update({where:{id:'pilot-full'},data:{xmlData:fullBefore.xmlData,summary:{update:{transportDetails:fullBefore.summary?.transportDetails}}}});
            await db.declarationSummary.update({where:{declarationId:'pilot-short'},data:{transportDetails:shortBefore.transportDetails}});
        }
    });
    it('retains control and removes only service links after owner account deletion',async()=>{
        await resetAndStart();
        await db.user.delete({where:{id:ownerId}});
        expect(await counts()).toMatchObject({links:2,control:1});
        expect(await closeDueHistoricalAliasPilot()).toBe(1);
        expect(await receipt()).toEqual({endReason:'owner-access-ended',pairCount:1});
        expect(await counts()).toMatchObject({links:0,control:1});
        expect(await db.declaration.count({where:{companyId}})).toBe(2);
    });
});
