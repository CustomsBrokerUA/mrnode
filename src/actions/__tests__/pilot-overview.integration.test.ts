// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
let overview: typeof import('../pilot-overview');
let db: typeof import('@/lib/db').db;

const access=vi.hoisted(()=>vi.fn());
vi.mock('server-only',()=>({}));
vi.mock('@/lib/archive-form-pilot-access',()=>({ getArchiveFormPilotContext:access }));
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
        const make=async(id:string,c:string,status:string,type:string,registeredDate:string,raw:string|null)=> {
            await db.declaration.create({data:{id,companyId:c,status,date:new Date('2026-10-29T18:00:00Z'),mrn:id,xmlData:raw,
                summary:{create:{declarationType:type,registeredDate:new Date(registeredDate),customsValue:200,invoiceValueUah:110}}}});
        };
        await make('a-pilot',companyId,'CLEARED','ІМ 40 ДЕ','2026-11-05T13:00:00Z',xml);
        await make('b-pilot',companyId,'CLEARED','ЕК 10 АА','2026-11-06T14:00:00Z',null);
        await make('ee-pilot',companyId,'CLEARED','ІМ 40 ЕЕ','2026-11-07T15:00:00Z',xml);
        await make('unfiled-pilot',companyId,'DRAFT','ІМ 40 ДЕ','2026-11-08T15:00:00Z',xml);
        await make('other-hidden',other,'CLEARED','ІМ 40 ДЕ','2026-11-09T16:00:00Z',xml);
        await db.backgroundSyncState.create({data:{companyId,credentialVersion:'synthetic',lastSeenAt:new Date(),
            days:{create:[{day:'2026-11-05',closed:true,verifiedAt:new Date()},{day:'2026-11-06',closed:false,verifiedAt:new Date()}]}}});
    });
    afterAll(async()=>{await db.backgroundSyncState.deleteMany({where:{companyId}});await db.declaration.deleteMany({where:{companyId:{in:[companyId,other]}}});await db.company.deleteMany({where:{id:{in:[companyId,other]}}});await db.$disconnect();});
    it('requires the active pilot for every data action',async()=>{
        access.mockResolvedValue(null);
        expect(await overview.getPilotOverview()).toBeNull();
        expect(await overview.getPilotOverviewDeclarations(range,0)).toBeNull();
        expect(await overview.getPilotOverviewPayments(range)).toEqual({ok:false,reason:'unavailable'});
    });
    it('groups archived data by registration, using the identical scope for drawer and payments',async()=>{
        access.mockResolvedValue({companyId});
        const v=await overview.getPilotOverview();
        expect(v?.days).toEqual([
            {day:'2026-11-05',count:1,imports:1,exports:0,customs:200,invoice:110,customsKnown:1},
            {day:'2026-11-06',count:1,imports:0,exports:1,customs:200,invoice:110,customsKnown:1},
        ]);
        expect(v?.verified).toEqual(['2026-11-05']);
        const list=await overview.getPilotOverviewDeclarations(range,0);
        expect(list?.total).toBe(2);
        expect(list?.rows.map(r=>r.number)).toEqual(['b-pilot','a-pilot']);
        expect(await overview.getPilotOverviewPayments(range)).toMatchObject({ok:true,values:[{code:'028',cents:1234}],scanned:2,incomplete:1});
    });
});
