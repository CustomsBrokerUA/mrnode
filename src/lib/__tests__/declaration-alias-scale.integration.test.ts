// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { afterAll, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({company:'alias-scale-fixture', user:'alias-scale-member', email:'scale@example.test'}));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({auth:async()=>({user:{id:fixture.user,email:fixture.email}})}));
vi.mock('@/lib/nbu-api',()=>({getUSDExchangeRateForDate:async()=>40}));

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:1/disabled');
const optedIn = process.env.MRNODE_DUPLICATE_DRY_RUN_TEST_DB==='1' &&
    ['postgres:','postgresql:'].includes(url.protocol) && url.hostname==='127.0.0.1' &&
    url.pathname==='/mrnode_duplicate_dry_run' && !url.search && !url.hash;

describe.runIf(optedIn)('aggregate-based synthetic historical duplicate reconciliation',()=>{
    let db: typeof import('@/lib/db').db;
    const {company,user,email}=fixture;
    const other='alias-scale-other';
    const near='2026-11-10', far='2026-10-10', fresh=(d:string)=>new Date(d+'T00:00:00Z');
    const pairs=47, safe=32; // Known audit counts only. No production record was copied.
    const toMrn=(i:number)=>'SYNTH-SCALE-'+String(i).padStart(3,'0');
    const detail=(mrn:string)=>'<ccd><MRN>'+mrn+'</MRN><ccd_proc><proc_name>Завершення митного оформлення</proc_name><pr_date>20261110T120000</pr_date></ccd_proc><ccd_status>R</ccd_status><ccd_22_01>UAH</ccd_22_01><ccd_goods><ccd_32_01>1</ccd_32_01></ccd_goods><ccd_goods><ccd_32_01>2</ccd_32_01></ccd_goods><ccd_payments><ccd_pay_code>028</ccd_pay_code><ccd_pay_sp>01</ccd_pay_sp><ccd_pay_sum>12.34</ccd_pay_sum></ccd_payments></ccd>';
    const list=(mrn:string,guid:string)=>JSON.stringify({data60_1:{guid,MRN:mrn}});
    afterAll(async()=>{if(db)await db.$disconnect();});

    it('reconciles a 47-pair synthetic corpus with exactly 32 eligible short copies',async()=>{
        ({db}=await import('@/lib/db'));
        await db.company.create({data:{id:company,name:'Synthetic fixture',edrpou:'00881223'}});
        await db.user.create({data:{id:user,email,passwordHash:'synthetic',activeCompanyId:company,
            companies:{create:{companyId:company,role:'MEMBER'}}}});
        await db.company.create({data:{id:other,name:'Independent synthetic fixture',edrpou:'00881224'}});
        await db.userCompany.create({data:{companyId:other,userId:user,role:'VIEWER'}});
        await db.declaration.create({data:{id:'scale-other',companyId:other,date:fresh(far),mrn:'SYNTH-SCALE-FOREIGN',
            customsId:'independent-test',status:'CLEARED'}});
        const add=(id:string,mrn:string,guid:string,day:string,xml:string,complete:boolean,amount:number,declarationType='ІМ 40 ДЕ')=>db.declaration.create({data:{
            id,companyId:company,customsId:guid,mrn,date:fresh(day),status:'CLEARED',xmlData:xml,
            summary:{create:{declarationType,registeredDate:fresh(day),customsValue:amount,
                invoiceValueUah:amount*2,customsCompletedAt:complete?new Date('2026-11-10T12:00:00Z'):null}},
        }});
        for(let i=0;i<pairs;i++){
            const mrn=toMrn(i),guid='synthetic-guid-'+i;
            const spaced=i<23?'ІМ 40 ДЕ':'ЕК 10 АА';
            const slashed=i<23?'ІМ / 40 / ДЕ':'ЕК / 10 / АА';
            await add('scale-winner-'+i,mrn,guid,near,detail(mrn),true,100,slashed);
            await add('scale-copy-'+i,mrn,' '+guid.toUpperCase()+' ',i<safe?far:near,
                i<safe?list(mrn,guid):detail(mrn),i>=safe,i<safe?15:100,
                i===safe?'ЕК 11 АА':i===safe+1?'ЕК // 10 / АА':spaced);
        }
        // One non-duplicate without details must remain in all applicable counts.
        await add('scale-standalone','SYNTH-STANDALONE','standalone',far,list('SYNTH-STANDALONE','standalone'),false,5);
        const beforeRows=await db.declaration.count({where:{companyId:company}});
        expect(beforeRows).toBe(95);
        const cli=execFileSync('bash',['scripts/dry-run-declaration-aliases.sh','--company-id',company,'--from','2026-10-01','--to','2026-11-30'],
            {encoding:'utf8',timeout:45_000});
        const result=JSON.parse(cli);
        expect(result).toMatchObject({mode:'dry-run',incomplete:false,counts:{candidates:47,eligible:32,evidenceUncertain:13,statusOrTypeUncertain:2,changedArchiveDay:32}});
        expect(result.metrics.archiveDateOrRegistration).toMatchObject({beforeRows:95,afterRows:63,beforeCustoms:'6685',afterCustoms:'6205'});
        expect(await db.declaration.count({where:{companyId:company}})).toBe(beforeRows);

        // Install the temporary ledger inside this disposable fixture only.
        const ddl=readFileSync('scripts/alias-ledger-prototype/schema.sql','utf8')
            .replace(/^--.*$/gm,'').split(';').map(s=>s.trim()).filter(s=>s && s!=='BEGIN' && s!=='COMMIT');
        await db.$transaction(async tx=>{for(const statement of ddl) await tx.$executeRawUnsafe(statement);});
        vi.stubEnv('MRNODE_LOCAL_ALIAS_MUTATION_GUARD','1');
        const req=createRequire(import.meta.url);
        const rehearsal=req('../../../scripts/alias-ledger-prototype/local-rehearsal.cjs');
        const {inspectStoredCompletion}=await import('@/lib/customs-completion');
        const key=randomBytes(32), scope={companyId:company,max:32};
        const getPreview=()=>rehearsal.preview(db,inspectStoredCompletion,scope,key);
        const archive=await import('@/actions/declarations');
        const overview=await import('@/actions/pilot-overview');
        const {GET}=await import('@/app/api/archive/export-extended/route');
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED','1');
        vi.stubEnv('MRNODE_OVERVIEW_ROLLOUT_ENABLED','1');
        vi.stubEnv('MRNODE_OVERVIEW_COMPLETION_DATES_ENABLED','0');
        const period={from:'2026-10-01',to:'2026-11-30'};
        const search={dateFrom:period.from,dateTo:period.to};
        async function capture() {
            const archived=await archive.getDeclarationsPaginated(1,20,search,null,'desc','list61');
            const stats=await archive.getArchiveStatistics(search,'list61');
            const dashboard=await overview.getPilotOverviewDeclarations(period,0,company,[company]);
            const payments=await overview.getPilotOverviewPayments(period,company,[company]);
            const xlsx=async(preview=false)=>GET(new Request('http://localhost/api/archive/export-extended?'+new URLSearchParams({
                ...search,companyIds:company,columns:'mrn',columnOrder:'mrn',...(preview?{preview:'1'}:{}),
            })));
            const preview=await xlsx(true); expect(preview.status).toBe(200);
            const file=await xlsx(); expect(file.status).toBe(200);
            const wb=new ExcelJS.Workbook();
            await wb.xlsx.load(await file.arrayBuffer());
            const rows:string[]=[];
            wb.worksheets[0].eachRow((row,n)=>{if(n>1)rows.push(String(row.getCell(1).value));});
            return {archive:archived.total, customs:stats.totalCustomsValue, dashboard:dashboard?.total, payments, preview:await preview.json(), rows:rows.sort()};
        }

        try {
        const before=await capture();
        expect(before).toMatchObject({archive:95,customs:6685,dashboard:95,preview:{found:95,ready:62,skipped:33},
            payments:{ok:true,values:[{code:'028',cents:76508}],scanned:95,incomplete:33}});
        const approved=await getPreview();
        expect(approved).toMatchObject({eligible:32,proof:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(JSON.stringify(approved)).not.toMatch(/scale-(winner|copy)-|SYNTH-SCALE-/);
        expect(await rehearsal.preview(db,inspectStoredCompletion,{...scope,max:31},key)).toMatchObject({blocked:true,eligible:32});
        expect(await rehearsal.apply(db,inspectStoredCompletion,scope,key,'c'.repeat(64))).toEqual({ok:false,reason:'preview-drift'});

        // Equal row counts do not authorize changed XML. Even reverting it
        // requires a new approval once the row version has changed.
        await db.declaration.update({where:{id:'scale-winner-0'},data:{xmlData:detail(toMrn(0)).replace('12.34','12.35')}});
        expect((await getPreview()).eligible).toBe(32);
        expect(await rehearsal.apply(db,inspectStoredCompletion,scope,key,approved.proof)).toEqual({ok:false,reason:'preview-drift'});
        await db.declaration.update({where:{id:'scale-winner-0'},data:{xmlData:detail(toMrn(0))}});
        const freshApproval=await getPreview();
        const aliases=async()=>Number((await db.$queryRaw<{n:bigint}[]>`SELECT count(*) AS n FROM "DeclarationAliasLedger"`)[0].n);
        await db.$executeRaw`ALTER TABLE "DeclarationAliasLedger" ADD CONSTRAINT "fixture_forced_alias_failure" CHECK ("declarationId" <> 'scale-copy-31')`;
        try {
            await expect(rehearsal.apply(db,inspectStoredCompletion,scope,key,freshApproval.proof)).rejects.toThrow();
            expect(await aliases()).toBe(0);
        } finally {
            await db.$executeRaw`ALTER TABLE "DeclarationAliasLedger" DROP CONSTRAINT "fixture_forced_alias_failure"`;
        }
        const active=await rehearsal.apply(db,inspectStoredCompletion,scope,key,freshApproval.proof);
        expect(active).toMatchObject({ok:true,linked:32,receipt:expect.stringMatching(/^[a-f0-9]{64}$/)});
        expect(await aliases()).toBe(64);
        expect(await db.declaration.count({where:{companyId:company}})).toBe(95);
        expect(await rehearsal.apply(db,inspectStoredCompletion,scope,key,freshApproval.proof)).toEqual({ok:false,reason:'already-active'});
        const during=await capture();
        const joint=[company,other], octRange={from:'2026-10-01',to:'2026-10-31'};
        const octSearch={dateFrom:octRange.from,dateTo:octRange.to};
        const mixed=await archive.getDeclarationsPaginated(1,20,octSearch,null,'desc','list61',joint);
        expect(mixed.declarations.map(x=>x.id).sort()).toEqual(['scale-other','scale-standalone']);
        const mixedDash=await overview.getPilotOverviewDeclarations(octRange,0,company,joint);
        expect(mixedDash?.rows.map(x=>x.id).sort()).toEqual(['scale-other','scale-standalone']);
        const mixedFile=await GET(new Request('http://localhost/api/archive/export-extended?'+new URLSearchParams({
            ...octSearch,companyIds:joint.join(','),preview:'1',columns:'mrn',columnOrder:'mrn',
        })));
        expect(mixedFile.status).toBe(200);
        expect(await mixedFile.json()).toMatchObject({found:2,ready:0,skipped:2});
        expect(during).toMatchObject({archive:63,customs:6205,dashboard:63,preview:{found:63,ready:62,skipped:1},
            payments:{ok:true,values:[{code:'028',cents:76508}],scanned:63,incomplete:1}});
        expect(during.rows).toEqual(before.rows);
        expect(during.rows).toHaveLength(124);
        const oct=await overview.getPilotOverviewDeclarations({from:'2026-10-01',to:'2026-10-31'},0,company,[company]);
        expect(oct?.rows.map(r=>r.id)).toEqual(['scale-standalone']);

        expect(await rehearsal.undo(db,scope,key,'c'.repeat(64))).toEqual({ok:false,reason:'receipt-drift'});
        expect(await aliases()).toBe(64);
        expect(await rehearsal.undo(db,scope,key,active.receipt)).toEqual({ok:true,unlinked:32});
        expect(await aliases()).toBe(0);
        expect(await db.declaration.count({where:{companyId:company}})).toBe(95);
        const restored=await capture();
        expect(restored).toMatchObject({archive:95,customs:6685,dashboard:95,preview:{found:95,ready:62,skipped:33}});
        expect(restored.rows).toEqual(before.rows);
        await db.$executeRaw`DROP TABLE "DeclarationAliasLedger"`;
        await db.$executeRaw`DROP INDEX "Declaration_companyId_id_alias_scope_key"`;

        } finally {vi.unstubAllEnvs();}
    },80_000);
});
