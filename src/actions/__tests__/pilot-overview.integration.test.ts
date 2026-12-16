// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
let overview: typeof import('../pilot-overview');
let db: typeof import('@/lib/db').db;

const auth = vi.hoisted(() => vi.fn());
const userId = 'overview-synthetic-viewer';
vi.mock('server-only',()=>({}));
vi.mock('@/auth', () => ({ auth }));
const dsn=new URL(process.env.DATABASE_URL??'postgresql://127.0.0.1:1/off');
const enabled=process.env.MRNODE_OVERVIEW_TEST_DB==='1'&&dsn.hostname==='127.0.0.1'&&dsn.pathname==='/mrnode_overview_test';
const companyId='overview-synthetic-company', other='overview-synthetic-other';
const xml='<ccd><ccd_status>R</ccd_status><ccd_payments><ccd_pay_code>028</ccd_pay_code><ccd_pay_sp>01</ccd_pay_sp><ccd_pay_sum>12.34</ccd_pay_sum></ccd_payments></ccd>';
const range={from:'2026-11-01',to:'2026-11-30'};

describe.runIf(enabled)('overview on isolated PostgreSQL',()=>{
    beforeAll(async()=>{
        overview=await import('../pilot-overview');
        ({db}=await import('@/lib/db'));
        await db.company.createMany({data:[{id:companyId,name:'Synthetic one',edrpou:'02401230'},{id:other,name:'Synthetic other',edrpou:'02401231'}]});
        await db.user.create({data:{id:userId,email:'overview-test@example.invalid',passwordHash:'not-used',activeCompanyId:companyId,
            companies:{create:{companyId,role:'VIEWER'}}}});
        const make=async(id:string,c:string,status:string,type:string,registeredDate:string,raw:string|null)=> {
            await db.declaration.create({data:{id,companyId:c,status,date:new Date('2026-10-29T18:00:00Z'),mrn:id,xmlData:raw,
                summary:{create:{declarationType:type,registeredDate:new Date(registeredDate),customsValue:200,invoiceValueUah:110}}}});
        };
        await make('a-pilot',companyId,'CLEARED','ІМ 40 ДЕ','2026-11-05T13:00:00Z',xml);
        await make('b-pilot',companyId,'CLEARED','ЕК 10 АА','2026-11-06T14:00:00Z',null);
        await make('ts-pilot',companyId,'CLEARED','/  / TS','2026-11-05T13:00:00Z',xml);
        await make('ee-pilot',companyId,'CLEARED','ІМ 40 ЕЕ','2026-11-07T15:00:00Z',xml);
        await make('unfiled-pilot',companyId,'DRAFT','ІМ 40 ДЕ','2026-11-08T15:00:00Z',xml);
        await make('other-hidden',other,'CLEARED','ІМ 40 ДЕ','2026-11-09T16:00:00Z',xml);
        await db.declaration.create({data:{id:'fallback-day',companyId,status:'CLEARED',
            date:new Date('2026-10-31T23:55:00Z'),mrn:'fallback-day'}});
        await db.backgroundSyncState.create({data:{companyId,credentialVersion:'synthetic',lastSeenAt:new Date(),
            days:{create:[{day:'2026-11-05',closed:true,verifiedAt:new Date()},{day:'2026-11-06',closed:false,verifiedAt:new Date()}]}}});
    });
    afterAll(async()=>{vi.unstubAllEnvs(); if (!db) return; await db.userCompany.deleteMany({where:{userId}}); await db.user.deleteMany({where:{id:userId}}); await db.backgroundSyncState.deleteMany({where:{companyId:{in:[companyId,other]}}});await db.declaration.deleteMany({where:{companyId:{in:[companyId,other]}}});await db.company.deleteMany({where:{id:{in:[companyId,other]}}});await db.$disconnect();});
    beforeEach(()=>{
        auth.mockResolvedValue({user:{id:userId,email:'overview-test@example.invalid',activeCompanyId:other}});
        vi.stubEnv('MRNODE_OVERVIEW_ROLLOUT_ENABLED','1');
        vi.stubEnv('MRNODE_OVERVIEW_COMPLETION_DATES_ENABLED','0');
    });
    const assertDenied=async()=>{
        const snapshot = await overview.getPilotOverview();
        if (process.env.MRNODE_OVERVIEW_ROLLOUT_ENABLED === '1' && (await auth())?.user) {
            expect(snapshot).toMatchObject({companyIds: [], days: [], hasMultipleCompanies: false});
        } else {
            expect(snapshot).toBeNull();
        }
        expect(await overview.getPilotOverviewDeclarations(range,0,userId,[companyId])).toBeNull();
        expect(await overview.getPilotOverviewPayments(range,userId,[companyId])).toEqual({ok:false,reason:'unavailable'});
    };
    it('stays off independently of the archive rollout and an expired pilot',async()=>{
        vi.stubEnv('MRNODE_OVERVIEW_ROLLOUT_ENABLED','');
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED','1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL','2000-01-01T00:00:00Z');
        await assertDenied();
    });
    it('groups archived data by registration, using the identical scope for drawer and payments',async()=>{
        const v=await overview.getPilotOverview();
        expect(v?.contextId).toBe(userId);
        expect(v?.companyIds).toEqual([companyId]);
        expect(v?.days).toEqual([
            {day:'2026-10-31',count:1,imports:0,exports:0,customs:0,invoice:0,customsKnown:0},
            {day:'2026-11-05',count:1,imports:1,exports:0,customs:200,invoice:110,customsKnown:1},
            {day:'2026-11-06',count:1,imports:0,exports:1,customs:200,invoice:110,customsKnown:1},
        ]);
        expect(v?.verified).toEqual(['2026-11-05']);
        const list=await overview.getPilotOverviewDeclarations(range,0,userId,[companyId]);
        expect(list?.total).toBe(2);
        expect(list?.rows.map(r=>r.number)).toEqual(['b-pilot','a-pilot']);
        expect(await overview.getPilotOverviewPayments(range,userId,[companyId])).toMatchObject({ok:true,values:[{code:'028',cents:1234}],scanned:2,incomplete:1});
    });
    it('keeps registration and fallback days consistent at the month boundary',async()=>{
        const october = {from:'2026-10-01',to:'2026-10-31'};
        expect((await overview.getPilotOverviewDeclarations(october,0,userId,[companyId]))?.rows.map(r=>r.number)).toEqual(['fallback-day']);
        expect(await overview.getPilotOverviewPayments(october,userId,[companyId])).toMatchObject({ok:true,scanned:1,incomplete:1});
    });
    it('keeps a non-active viewer selection read-only and deduplicates all scopes with one winning date and payment',async()=>{
        const selected = [other, companyId];
        expect(await overview.getPilotOverview([other],userId)).toBeNull();
        await db.userCompany.create({data:{userId,companyId:other,role:'VIEWER'}});
        await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{role:'OWNER'}});
        await db.declaration.create({data:{id:'dupe-active',companyId,status:'CLEARED',mrn:'UNIQUE-MRN',date:new Date('2026-10-31T12:00:00Z')}});
        await db.declaration.create({data:{id:'dupe-complete',companyId:other,status:'CLEARED',mrn:' UNIQUE-MRN ',date:new Date('2026-10-31T12:00:00Z'),xmlData:xml,
            summary:{create:{declarationType:'ІМ 40 ДЕ',registeredDate:new Date('2026-11-12T15:00:00Z'),customsValue:300}}}});
        await db.backgroundSyncState.create({data:{companyId:other,credentialVersion:'synthetic',lastSeenAt:new Date(),
            lastCompletedAt:new Date('2026-11-08T12:00:00Z'),
            days:{create:[{day:'2026-11-05',closed:true,verifiedAt:new Date()},{day:'2026-11-06',closed:true,verifiedAt:new Date()}]}}});
        try {
            const single=await overview.getPilotOverview([other],userId);
            expect(single?.companyIds).toEqual([other]);
            expect(single?.days.map(row=>row.day)).toEqual(['2026-11-09','2026-11-12']);
            expect((await overview.getPilotOverviewDeclarations(range,0,userId,[other]))?.rows.map(row=>row.id)).toEqual(['dupe-complete','other-hidden']);
            const combined=await overview.getPilotOverview(selected,userId);
            expect(combined?.days.map(row=>[row.day,row.count])).toEqual([
                ['2026-10-31',1],['2026-11-05',1],['2026-11-06',1],['2026-11-09',1],['2026-11-12',1],
            ]);
            expect(combined?.verified).toEqual(['2026-11-05']);
            expect(combined?.lastCheckedAt).toBeNull(); // The active company has no completion checkpoint.
            const rows=await overview.getPilotOverviewDeclarations(range,0,userId,selected);
            expect(rows?.total).toBe(4);
            expect(rows?.rows.map(row=>row.id)).toEqual(['dupe-complete','other-hidden','b-pilot','a-pilot']);
            expect(await overview.getPilotOverviewPayments(range,userId,selected)).toMatchObject({ok:true,values:[{code:'028',cents:3702}],scanned:4,incomplete:1});
            expect((await db.user.findUnique({where:{id:userId}}))?.activeCompanyId).toBe(companyId);

            await db.userCompany.update({where:{userId_companyId:{userId,companyId:other}},data:{isActive:false}});
            expect(await overview.getPilotOverview(selected,userId)).toBeNull();
            expect(await overview.getPilotOverviewDeclarations(range,0,userId,selected)).toBeNull();
            expect(await overview.getPilotOverviewPayments(range,userId,selected)).toEqual({ok:false,reason:'unavailable'});
        } finally {
            await db.backgroundSyncState.deleteMany({where:{companyId:other}});
            await db.declaration.deleteMany({where:{id:{in:['dupe-active','dupe-complete']}}});
            await db.userCompany.deleteMany({where:{userId,companyId:other}});
        }
    });
    it('uses confirmed Kyiv completion dates consistently in tiles, list and payments without registration fallback', async () => {
        vi.stubEnv('MRNODE_OVERVIEW_COMPLETION_DATES_ENABLED','1');
        const ids = ['completion-before-midnight','completion-copy-old','completion-copy-win','completion-pending','completion-no-summary'];
        const group = [companyId, other];
        const cashXml = (moment: string, amount: string) => `<ccd><MRN>TEST</MRN><ccd_status>R</ccd_status>
            <ccd_registered>20261031T180000</ccd_registered>
            <ccd_proc><proc_name>Завершення митного оформлення</proc_name><pr_date>${moment}</pr_date></ccd_proc>
            <ccd_payments><ccd_pay_code>028</ccd_pay_code><ccd_pay_sp>01</ccd_pay_sp><ccd_pay_sum>${amount}</ccd_pay_sum></ccd_payments></ccd>`;
        const add = async (id: string, owner: string, mrn: string, moment: string, amount: string, status = 'CLEARED') => {
            const xmlData = JSON.stringify({data61_1:cashXml(moment, amount)});
            await db.declaration.create({data:{id,companyId:owner,mrn,date:new Date('2026-10-30T16:00:00Z'),xmlData,status}});
            const { updateDeclarationSummary } = await import('@/lib/declaration-summary');
            await updateDeclarationSummary(id, xmlData);
            await db.declarationSummary.update({where:{declarationId:id},data:{declarationType:'ІМ 40 ДЕ',customsValue:100}});
        };
        await db.userCompany.create({data:{userId,companyId:other,role:'VIEWER'}});
        try {
            await add(ids[0],companyId,'AT-END','20261031T235959','2.01');
            await add(ids[1],companyId,'SAME-MRN','20261031T235958','99.99');
            await add(ids[2],other,' SAME-MRN ','20261101T000001','3.02');
            await add(ids[3],other,'PENDING','20261101T100000','11.11','PROCESSING');
            await db.declaration.create({ data: { id:ids[4],companyId:other,mrn:'MISSING',status:'CLEARED',date:new Date('2026-11-01T12:00:00Z') } });
            expect(await db.declarationSummary.findUnique({where:{declarationId:ids[2]},select:{customsCompletedAt:true,registeredDate:true}}))
                .toMatchObject({customsCompletedAt:new Date('2026-11-01T00:00:01Z'),registeredDate:expect.any(Date)});
            const snapshot = await overview.getPilotOverview(group,userId);
            expect(snapshot).toMatchObject({completionDates:true,verified:[],firstDay:'2026-10-31',undatedCompleted:5,
                days:[{day:'2026-10-31',count:1,customs:100},{day:'2026-11-01',count:1,customs:100}]});
            const october={from:'2026-10-01',to:'2026-10-31'};
            const november={from:'2026-11-01',to:'2026-11-01'};
            expect(await overview.getPilotOverviewDeclarations(october,0,userId,group)).toMatchObject({total:1,rows:[{id:ids[0],day:'2026-10-31'}]});
            expect(await overview.getPilotOverviewDeclarations(november,0,userId,group)).toMatchObject({total:1,rows:[{id:ids[2],day:'2026-11-01'}]});
            expect(await overview.getPilotOverviewPayments(october,userId,group)).toMatchObject({ok:true,scanned:1,values:[{code:'028',cents:201}]});
            expect(await overview.getPilotOverviewPayments(november,userId,group)).toMatchObject({ok:true,scanned:1,values:[{code:'028',cents:302}]});
            await db.userCompany.update({where:{userId_companyId:{userId,companyId:other}},data:{isActive:false}});
            expect(await overview.getPilotOverview(group,userId)).toBeNull();
            expect(await overview.getPilotOverviewDeclarations(november,0,userId,group)).toBeNull();
            expect(await overview.getPilotOverviewPayments(november,userId,group)).toEqual({ok:false,reason:'unavailable'});
        } finally {
            await db.declaration.deleteMany({where:{id:{in:ids}}});
            await db.userCompany.deleteMany({where:{userId,companyId:other}});
        }
    });
    it('verifies only scoped coverage aggregates and flags payloads lacking a summary before activation', async () => {
        const company = 'verification-company', inactive = 'verification-inactive';
        const companies = [company, inactive];
        await db.company.createMany({data:[
            {id:company,name:'Verification fixtures',edrpou:'96429641'},
            {id:inactive,name:'Excluded fixtures',edrpou:'96429642',isActive:false},
        ]});
        await db.userCompany.createMany({data:companies.map(companyId=>({userId,companyId,role:'VIEWER'}))});
        try {
            const add = (suffix: string, companyId: string, xmlData: string | null, summary?: { customsCompletedAt?: Date }, status = 'CLEARED') =>
                db.declaration.create({data:{id:'verification-'+suffix,companyId,xmlData,status,
                    ...(summary ? {summary:{create:summary}} : {})}});
            await add('without-summary',company,xml);
            await add('without-summary-or-payload',company,null);
            await add('empty-payload',company,'',{});
            await add('unfilled',company,xml,{});
            await add('filled',company,xml,{customsCompletedAt:new Date('2026-11-01T00:00:01Z')});
            await add('pending',company,xml,{},'PROCESSING');
            await add('inactive',inactive,xml);
            const verify = (...args: string[]) => JSON.parse(execFileSync(process.execPath,
                ['scripts/verify-overview-completion.cjs',...args], {encoding:'utf8'}));
            expect(verify('--company-id',company)).toEqual({
                companies:1, companiesWithCleared:1, companiesWithoutFilled:0, companiesWithMissingSummaryAndPayload:1,
                cleared:5, filled:1, noSummaryNoPayload:1, noSummaryWithPayload:1, summaryNoPayload:1, summaryPayloadUnfilled:1,
                earliestFilledDay:'2026-11-01',latestFilledDay:'2026-11-01',done:true,nextCompanyCursor:null,
                missingSummaryWithPayloadAlarm:true,
            });
            const first=verify('--after','verification-', '--size','1');
            expect(first).toMatchObject({companies:1,cleared:5,nextCompanyCursor:company,done:false});
            expect(verify('--after',first.nextCompanyCursor,'--size','1')).toMatchObject({
                companies:0, cleared:0,nextCompanyCursor:null,done:true,missingSummaryWithPayloadAlarm:false,
            });
            expect(verify('--company-id',inactive)).toMatchObject({companies:0,cleared:0,done:true});
        } finally {
            await db.declaration.deleteMany({where:{companyId:{in:companies}}});
            await db.userCompany.deleteMany({where:{userId,companyId:{in:companies}}});
            await db.company.deleteMany({where:{id:{in:companies}}});
        }
    });
    it('updates only the isolated demo fixture and excludes it from the real readiness audit', async () => {
        const {updateDemoDates}=createRequire(import.meta.url)('../../../scripts/demo-overview-completion.cjs');
        const {inspectStoredCompletion}=await import('@/lib/customs-completion');
        const companyId='demo-date-fixture-c', demoId='demo-date-fixture-u';
        const verify=()=>JSON.parse(execFileSync(process.execPath,['scripts/verify-overview-completion.cjs','--company-id',companyId],{encoding:'utf8'}));
        await db.company.create({data:{id:companyId,edrpou:'90837544',name:'ДЕМО: ТОВ "ТрансЛогістик Плюс"'}});
        await db.user.create({data:{id:demoId,email:'test@gmail.com'}});
        await db.userCompany.create({data:{userId:demoId,companyId,role:'OWNER'}});
        const registered=new Date('2026-10-31T23:50:00Z');
        try {
            for(let i=0;i<30;i++){
                await db.declaration.create({data:{id:'demo-completion-test-'+i,companyId,status:'CLEARED',xmlData:i%2?xml:JSON.stringify({data60_1:{keep:true},data61_1:xml}),
                    summary:{create:{declarationType:'ІМ / 40 / ДЕ',registeredDate:registered,customsValue:200,invoiceValueUah:110}}}});
            }
            expect(verify()).toMatchObject({companies:0,cleared:0});
            const preview=await updateDemoDates(db,inspectStoredCompletion);
            expect(preview).toMatchObject({matched:30,digest:expect.stringMatching(/^[a-f0-9]{64}$/)});
            expect(JSON.stringify(preview)).not.toContain('demo-completion-test');
            await db.userCompany.create({data:{userId,companyId,role:'VIEWER'}});
            try{
                expect(verify()).toMatchObject({companies:1,cleared:30,filled:0});
                await expect(updateDemoDates(db,inspectStoredCompletion,{mode:'apply',approvedDigest:preview.digest,backupAt:Date.now()})).rejects.toThrow('not-demo-only');
            }finally{await db.userCompany.deleteMany({where:{userId,companyId}});}
            await expect(updateDemoDates(db,inspectStoredCompletion,{mode:'apply',approvedDigest:preview.digest,backupAt:Date.now()})).resolves.toEqual({updated:30});
            const rows=await db.declaration.findMany({where:{companyId},include:{summary:true}});
            expect(rows).toHaveLength(30);
            for(const row of rows){
                expect(row.xmlData).toContain('MRNODE_DEMO_FIXTURE');
                expect(row.xmlData).toContain('Демонстраційний запис');
                expect(inspectStoredCompletion(row.xmlData).completedAt).toEqual(row.summary?.customsCompletedAt);
                expect(row.summary?.registeredDate).toEqual(registered);
                expect(row.summary?.customsValue).toBe(200);
                expect(row.summary?.invoiceValueUah).toBe(110);
            }
            expect(verify()).toMatchObject({companies:0,cleared:0});
        }finally{
            await db.declaration.deleteMany({where:{companyId}});
            await db.userCompany.deleteMany({where:{companyId}});
            await db.company.delete({where:{id:companyId}});
            await db.user.delete({where:{id:demoId}});
        }
    });
    it('counts undated detail states for the authorized selection without changing registration-mode totals', async () => {
        vi.stubEnv('MRNODE_OVERVIEW_DETAIL_NOTICE_ENABLED','1');
        const prior = await db.userCompany.findUniqueOrThrow({where:{userId_companyId:{userId,companyId}},select:{role:true}});
        await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{role:'MEMBER'}});
        const ids=['notice-list','notice-copy','notice-detail','notice-unknown','notice-ee'];
        await db.userCompany.create({data:{userId,companyId:other,role:'VIEWER'}});
        const add=(id:string,company:string,mrn:string,xmlData:string|null,declarationType='ІМ 40 ДЕ',customsCompletedAt?:Date)=>
            db.declaration.create({data:{id,companyId:company,mrn,xmlData,status:'CLEARED',date:new Date('2026-11-19Z'),
                summary:{create:{declarationType,customsCompletedAt}}}});
        try {
            await add(ids[0],companyId,'NOTICE-DUP','{"data60_1":{}}');
            await add(ids[1],other,'NOTICE-DUP',xml,'ІМ 40 ДЕ',new Date('2026-11-19Z'));
            await add(ids[2],other,'NOTICE-DETAIL',xml);
            await add(ids[3],other,'NOTICE-UNKNOWN','{"differentData":true}');
            await add(ids[4],other,'NOTICE-EE',null,'ІМ 40 ЕЕ');
            const selected=[companyId,other];
            expect(await overview.getPilotOverview(selected,userId)).toMatchObject({
                completionNotice:{missingDetail:2,storedDetail:3,uncertain:1},
            });
            expect((await overview.getPilotOverview(selected,userId))?.completionDates).toBeUndefined();
            await db.userCompany.update({where:{userId_companyId:{userId,companyId:other}},data:{isActive:false}});
            expect(await overview.getPilotOverview(selected,userId)).toBeNull();
        } finally {
            vi.stubEnv('MRNODE_OVERVIEW_DETAIL_NOTICE_ENABLED','0');
            await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{role:prior.role}});
            await db.declaration.deleteMany({where:{id:{in:ids}}});
            await db.userCompany.deleteMany({where:{userId,companyId:other}});
        }
    });
    it('keeps complete twins and unrelated GUID collisions out of the manual-detail advice',async()=>{
        vi.stubEnv('MRNODE_OVERVIEW_DETAIL_NOTICE_ENABLED','1');
        const prior=(await overview.getPilotOverview())!.completionNotice!;
        const ids=['notice-stale','notice-complete','notice-missing-a','notice-missing-b','notice-unrelated'];
        try {
            for (const [i, id] of ids.entries()) {
                await db.declaration.create({data:{id,companyId,status:'CLEARED',date:new Date('2026-11-19Z'),
                    customsId:['Synthetic-A','SYNTHETIC-A','Synthetic-B','SYNTHETIC-B','SYNTHETIC-A'][i],
                    mrn:['SAME-A','same-a','SAME-B','same-b','OTHER-MRN'][i],xmlData:i===1?xml:null,
                    summary:{create:{declarationType:'ІМ 40 ДЕ',customsCompletedAt:i===1?new Date('2026-11-19Z'):null}}}});
            }
            // Complete twin suppresses the stale copy. Both-missing twins count once.
            // The unrelated MRN stays unresolved, never borrowing the complete row's evidence.
            expect((await overview.getPilotOverview())?.completionNotice).toEqual({
                ...prior,uncertain:prior.uncertain+2,
            });
        } finally {
            await db.declaration.deleteMany({where:{id:{in:ids}}});
        }
    });
    it('recognizes historical JSON-escaped XML and distinguishes genuine gaps from saved details', async () => {
        vi.stubEnv('MRNODE_OVERVIEW_DETAIL_NOTICE_ENABLED','1');
        const prior=(await overview.getPilotOverview())!.completionNotice!;
        const prefix='notice-legacy-';
        const historicXml='<?xml version="1.0" encoding="windows-1251"?>\r\n\t'+xml;
        const detail=JSON.stringify({data60_1:{},data61_1:historicXml});
        const list=JSON.stringify({data60_1:{}});
        const add=(id:string,guid:string,mrn:string,xmlData:string,completed=false)=>
            db.declaration.create({data:{id:prefix+id,companyId,customsId:guid,mrn,xmlData,status:'CLEARED',
                date:new Date('2026-11-19Z'),summary:{create:{declarationType:'ІМ 40 ДЕ',
                    customsCompletedAt:completed?new Date('2026-11-19Z'):null}}}});
        try {
            for(let i=0;i<32;i++){
                await add('short-'+i,'legacy-guid-'+i,'LEGACY-MRN-'+i,list);
                await add('full-'+i,'LEGACY-GUID-'+i,'LEGACY-MRN-'+i,detail,true);
            }
            await add('saved-no-date','legacy-no-date-guid','LEGACY-NO-DATE',detail);
            await add('missing','legacy-missing-guid','LEGACY-NO-DETAIL',list);
            await add('unreadable','legacy-unknown-guid','LEGACY-UNKNOWN',
                JSON.stringify({data61_1:'<?xml version="1.0"?>\r\n<not-a-declaration>unknown</not-a-declaration>'}));
            // A conflicting opaque record must not be silently suppressed just
            // because there is a readable record sharing both identifiers.
            await add('opaque','legacy-opaque-guid','LEGACY-OPAQUE','{"unknown":true}');
            await add('opaque-full','legacy-opaque-guid','LEGACY-OPAQUE',detail,true);
            const result=await overview.getPilotOverview();
            expect(result?.completionNotice).toEqual({
                missingDetail:prior.missingDetail+1,storedDetail:prior.storedDetail+1,uncertain:prior.uncertain+2,
            });
            expect(result?.completionDates).toBeUndefined();
            expect(await db.declaration.count({where:{companyId,id:{startsWith:prefix}}})).toBe(69);
        } finally {
            await db.declaration.deleteMany({where:{companyId,id:{startsWith:prefix}}});
        }
    });
    it('uses an explicit selection independent of the header and excludes EE despite an old enabled setting', async () => {
        await db.userCompany.create({data:{userId,companyId:other,role:'MEMBER'}});
        await db.company.update({where:{id:companyId},data:{syncSettings:{showEeDeclarations:true}}});
        try {
            await db.user.update({where:{id:userId},data:{activeCompanyId:null}});
            expect(await overview.getPilotOverview()).toMatchObject({companyIds:[], days:[], hasMultipleCompanies:true});
            const selected = [companyId, other];
            const initial = await overview.getPilotOverview(selected, userId);
            expect(initial?.days.map(d=>d.day)).not.toContain('2026-11-07');
            expect(await overview.getPilotOverviewDeclarations(range,0,userId,selected)).toMatchObject({total:3});
            expect(await overview.getPilotOverviewPayments(range,userId,selected)).toMatchObject({ok:true,scanned:3});
            await db.user.update({where:{id:userId},data:{activeCompanyId:other}});
            expect(await overview.getPilotOverview(selected, userId)).toEqual(initial);
        } finally {
            await db.user.update({where:{id:userId},data:{activeCompanyId:companyId}});
            await db.company.update({where:{id:companyId},data:{syncSettings:{}}});
            await db.userCompany.delete({where:{userId_companyId:{userId,companyId:other}}});
        }
    });
    it('rejects malformed selection or a stale account context rather than broadening scope',async()=>{
        for (const input of [[],[companyId,companyId],[''],['unknown'],[123],{id:companyId}]) {
            expect(await overview.getPilotOverview(input,userId)).toBeNull();
        }
        expect(await overview.getPilotOverview([companyId],other)).toBeNull();
    });
    it('rejects mismatched or missing selection and checks revocation, deletion, and authentication on every read',async()=>{
        expect(await overview.getPilotOverviewDeclarations(range,0,other,[companyId])).toBeNull();
        expect(await overview.getPilotOverviewPayments(range,undefined,[companyId])).toEqual({ok:false,reason:'unavailable'});
        const membership = {userId_companyId:{userId,companyId}};
        await db.userCompany.update({where:membership,data:{isActive:false}});
        await assertDenied();
        await db.userCompany.update({where:membership,data:{isActive:true}});
        await db.company.update({where:{id:companyId},data:{deletedAt:new Date()}});
        await assertDenied();
        await db.company.update({where:{id:companyId},data:{deletedAt:null,isActive:false}});
        await assertDenied();
        await db.company.update({where:{id:companyId},data:{isActive:true}});
        auth.mockResolvedValue(null);
        await assertDenied();
    });
});
