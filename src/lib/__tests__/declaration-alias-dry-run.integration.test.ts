// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const dsn = new URL(process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:1/disabled');
const enabled = process.env.MRNODE_DUPLICATE_DRY_RUN_TEST_DB === '1' &&
    dsn.hostname === '127.0.0.1' && dsn.pathname === '/mrnode_duplicate_dry_run';
const company='dry-run-synthetic-company', other='dry-run-other-company';
let db: typeof import('@/lib/db').db;
const stamp='2026-11-10T12:00:00Z';
const details='<ccd><MRN>SYNTH-SAME</MRN><ccd_proc><proc_name>Завершення митного оформлення</proc_name><pr_date>20261110T120000</pr_date></ccd_proc></ccd>';
const list=JSON.stringify({data60_1:{guid:'same-guid',MRN:'SYNTH-SAME'}});
const ids=['winner','loser','only','other','ambiguous-a','ambiguous-b','busy-a','busy-b'];

describe.runIf(enabled)('archive duplicate dry-run CLI on disposable PostgreSQL',()=>{
    beforeAll(async()=>{
        ({db}=await import('@/lib/db'));
        for (const [index, id] of [company,other].entries()) {
            await db.company.create({data:{id,name:'Synthetic '+index,edrpou:'0270628'+index}});
            await db.user.create({data:{id:id+'-member',email:index+'@dry-run.example.test',passwordHash:'unused',
                activeCompanyId:id,companies:{create:{companyId:id,role:'MEMBER'}}}});
        }
        async function add(key:string,companyId:string, guid:string,mrn:string, date:string,raw:string|null,complete=false,customsValue=0){
            return db.declaration.create({data:{id:'dry-run-'+key,companyId,customsId:guid,mrn,date:new Date(date+'T00:00:00Z'),status:'CLEARED',xmlData:raw,
                summary:{create:{declarationType:'ІМ 40 ДЕ', customsValue,invoiceValueUah:customsValue*2,
                    registeredDate:new Date(date+'T00:00:00Z'),customsCompletedAt:complete?new Date(stamp):null}}}});
        }
        await add('winner',company,'SAME-GUID','SYNTH-SAME','2026-11-10',details,true,100);
        const loser=await add('loser',company,' same-guid ',' synth-same ','2026-10-10',list,false,15);
        await db.declarationComment.create({data:{declarationId:loser.id,text:'Synthetic retained comment'}});
        await add('only',company,'unique','SYNTH-UNIQUE','2026-10-20',list,false,5);
        await add('other',other,'SAME-GUID','SYNTH-SAME','2026-10-10',list,false,700);
        await add('ambiguous-a',company,'ambiguous','SYNTH-AMB','2026-12-11',details,true);
        await add('ambiguous-b',company,'AMBIGUOUS','synth-amb','2026-12-11',details,true);
        await add('busy-a',company,'busy','SYNTH-BUSY','2026-12-12',details,true);
        await add('busy-b',company,'BUSY','synth-busy','2026-12-12',list);
        await db.backgroundSyncState.create({data:{companyId:company,credentialVersion:'unused',lastSeenAt:new Date()}});
        await db.backgroundSyncDetail.create({data:{companyId:company,guid:'busy',priorityDay:'2026-12-11',retryAt:new Date()}});
    });
    afterAll(async()=>{
        if(!db) return;
        await db.declaration.deleteMany({where:{id:{in:ids.map(id=>'dry-run-'+id)}}});
        await db.userCompany.deleteMany({where:{companyId:{in:[company,other]}}});
        await db.user.deleteMany({where:{id:{in:[company,other].map(id=>id+'-member')}}});
        await db.company.deleteMany({where:{id:{in:[company,other]}}});
        await db.$disconnect();
    });
    it('fails closed before any connection for an apply attempt or a non-local configured database',()=>{
        const run=(args:string[],env:NodeJS.ProcessEnv)=>execFileSync(process.execPath,['scripts/dry-run-declaration-aliases.cjs',...args],
            {encoding:'utf8',env,timeout:5000,stdio:'pipe'});
        expect(()=>run(['--company-id',company,'--apply'],process.env)).toThrow();
        expect(()=>run(['--company-id',company],{...process.env,DATABASE_URL:'postgresql://unused@not-a-live-host.invalid/mrnode_duplicate_dry_run'})).toThrow();
    });
    it('returns no simulation or private data when candidate bound is exceeded',()=>{
        const out=execFileSync('bash',['scripts/dry-run-declaration-aliases.sh','--company-id',company,'--max-pairs','1'],
            {encoding:'utf8',timeout:30_000});
        expect(JSON.parse(out)).toEqual({mode:'dry-run',incomplete:true,reason:'candidate-bound-exceeded'});
    },40_000);
    it('calculates aggregate period differences with saved dates, versions and children unchanged',async()=>{
        const snapshot=()=>db.declaration.findMany({where:{companyId:{in:[company,other]}},include:{summary:true,comments:true},
            orderBy:{id:'asc'}});
        const before=await snapshot();
        const run=execFileSync('bash',['scripts/dry-run-declaration-aliases.sh','--company-id',company,
            '--from','2026-10-01','--to','2026-10-31'],{encoding:'utf8',timeout:30_000});
        expect(run).not.toMatch(/SYNTH-SAME|dry-run-(winner|loser)|Synthetic retained comment/);
        const data=JSON.parse(run);
        expect(data).toMatchObject({mode:'dry-run',incomplete:false,counts:{
            candidates:3,eligible:1,changedArchiveDay:1,withPreservedRelations:1,blockedByWorkOrMarker:1,evidenceUncertain:1,
        },metrics:{
            archiveDateOrRegistration:{beforeRows:2,afterRows:1,beforeCustoms:'20',afterCustoms:'5',beforeInvoice:'40',afterInvoice:'10'},
            overviewRegistration:{beforeRows:2,afterRows:1,beforeCustoms:'20',afterCustoms:'5'},
            overviewCompletion:{beforeRows:0,afterRows:0},
        }});
        expect(await snapshot()).toEqual(before);
    },40_000);
});
