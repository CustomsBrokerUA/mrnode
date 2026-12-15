// @vitest-environment node
import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ auth: vi.fn(), access: vi.fn(), fullAccess: vi.fn(), details: vi.fn(), list: vi.fn(), summary: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/company-access', async (original) => ({ ...(await original<typeof import('@/lib/company-access')>()), requireActiveCompanyAccess: mocks.access, requireActiveCompanyFullAccess: mocks.fullAccess, getActiveCompanyFullAccess: mocks.fullAccess }));
vi.mock('@/lib/customs-api', () => ({ CustomsService: class { getDeclarationDetails = mocks.details; getDeclarationsList = mocks.list; } }));
vi.mock('@/lib/crypto', () => ({ decrypt: async () => 'fake-test-token' }));
vi.mock('@/lib/declaration-summary', () => ({ updateDeclarationSummary: mocks.summary }));
vi.mock('@/lib/statistics-cache', () => ({ invalidateCompanyStatisticsCache: vi.fn(), clearAllStatisticsCache: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost:1/disabled');
const enabled = process.env.MRNODE_BACKGROUND_SYNC_TEST_DB === '1' &&
    ['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/mrnode_bg_test';
const owner = 'restore-test-owner';
const company = 'restore-test-company';
const other = 'restore-test-other';
const fakeEncryptedToken = 'not-a-real-key';
const oldDate = new Date('2025-08-15T00:00:00Z');

let db: typeof import('../db').db;
let lib: typeof import('../deleted-declarations');
let action: typeof import('@/actions/deleted-declarations');
let syncGuard: typeof import('../sync-declaration-guard');

function response(mrn: string, guid: string) {
    return { success: true, data: { xml: '<ccd><MRN>' + mrn + '</MRN><guid>' + guid + '</guid><ccd_registered>20250131T232500</ccd_registered><ccd_status>R</ccd_status></ccd>' } };
}
async function marker(id: string, mrn: string | null, customsId: string | null, companyId = company) {
    return db.deletedDeclaration.create({ data: { id, companyId, mrn, customsId, deletedBy: owner, archiveDate: oldDate } });
}

describe.runIf(enabled)('deletion markers and selected restore on isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('../db'));
        lib = await import('../deleted-declarations');
        action = await import('@/actions/deleted-declarations');
        syncGuard = await import('../sync-declaration-guard');
    });

    async function clean() {
        await db.backgroundSyncGate.deleteMany({ where: { id: 'customs' } });
        await db.declaration.deleteMany({ where: { companyId: { in: [company, other] } } });
        await db.userCompany.deleteMany({ where: { userId: owner } });
        await db.user.deleteMany({ where: { id: owner } });
        await db.company.deleteMany({ where: { id: { in: [company, other] } } });
    }

    beforeEach(async () => {
        await clean();
        vi.resetAllMocks();
        await db.company.createMany({ data: [
            { id: company, name: 'Synthetic A', edrpou: '81000001', customsToken: fakeEncryptedToken },
            { id: other, name: 'Synthetic B', edrpou: '81000002' },
        ] });
        await db.user.create({ data: { id: owner, email: 'restore-test@example.test', passwordHash: 'not-a-password', activeCompanyId: company } });
        await db.userCompany.create({ data: { userId: owner, companyId: company, isActive: true, role: 'OWNER' } });
        mocks.auth.mockResolvedValue({ user: { id: owner, email: 'restore-test@example.test' } });
        mocks.access.mockResolvedValue({ success: true, companyId: company, role: 'OWNER' });
        mocks.fullAccess.mockResolvedValue({ success: true, companyId: company, role: 'OWNER', customsToken: fakeEncryptedToken, edrpou: '81000001' });
        mocks.summary.mockResolvedValue(undefined);
    });

    afterAll(async () => {
        await clean();
        await db.$disconnect();
    });

    it('deletes by period only for the explicitly named, authorized company', async () => {
        const { deleteDeclarationsByPeriod } = await import('@/actions/declarations');
        const date = new Date('2025-08-15T12:00:00Z');
        const a = await db.declaration.create({ data: { companyId: company, mrn: 'SYNTH-PERIOD-A', date } });
        const b = await db.declaration.create({ data: { companyId: other, mrn: 'SYNTH-PERIOD-B', date } });
        const hidden = await db.declaration.create({ data: { companyId: other, mrn: '25TS-SYNTH-HIDDEN', date } });
        await db.userCompany.create({ data: { userId: owner, companyId: other, isActive: true, role: 'VIEWER' } });

        expect(await deleteDeclarationsByPeriod(date, date, '')).toHaveProperty('error');
        expect(await deleteDeclarationsByPeriod(date, date, other)).toHaveProperty('error');
        await db.userCompany.update({ where: { userId_companyId: { userId: owner, companyId: other } },
            data: { isActive: false, role: 'MEMBER' } });
        expect(await deleteDeclarationsByPeriod(date, date, other)).toHaveProperty('error');
        expect(await db.declaration.count({ where: { id: { in: [a.id, b.id, hidden.id] } } })).toBe(3);

        await db.userCompany.update({ where: { userId_companyId: { userId: owner, companyId: other } }, data: { isActive: true } });
        mocks.access.mockClear();
        expect(await deleteDeclarationsByPeriod(date, date, other)).toEqual({ success: true, count: 1 });
        expect(mocks.access).not.toHaveBeenCalled();
        expect(await db.declaration.findUnique({ where: { id: b.id } })).toBeNull();
        expect(await db.declaration.count({ where: { id: { in: [a.id, hidden.id] } } })).toBe(2);
        expect(await db.deletedDeclaration.count({ where: { companyId: other, mrn: 'SYNTH-PERIOD-B' } })).toBe(1);
    });

    it('deletes only explicitly named archive rows as member and refuses partial or stale selections', async () => {
        const { deleteDeclaration, deleteDeclarationsByIds } = await import('@/actions/declarations');
        const add = (companyId: string, mrn: string) => db.declaration.create({ data: { companyId, mrn, date: oldDate } });
        const active = await add(company, 'SYNTH-ROW-A');
        const [one, two, three, hidden] = await Promise.all([
            add(other, 'SYNTH-ROW-B1'), add(other, 'SYNTH-ROW-B2'), add(other, 'SYNTH-ROW-B3'), add(other, '25TS-ROW-HIDDEN'),
        ]);
        await db.userCompany.create({ data: { userId: owner, companyId: other, isActive: true, role: 'VIEWER' } });
        const membership = { userId_companyId: { userId: owner, companyId: other } };
        expect(await deleteDeclaration(one.id, '')).toHaveProperty('error');
        expect(await deleteDeclaration(one.id, company)).toHaveProperty('error');
        expect(await deleteDeclaration(one.id, other)).toHaveProperty('error');
        await db.userCompany.update({ where: membership, data: { isActive: false, role: 'MEMBER' } });
        expect(await deleteDeclarationsByIds([two.id, three.id], other)).toHaveProperty('error');
        await db.userCompany.update({ where: membership, data: { isActive: true } });
        expect(await deleteDeclarationsByIds([one.id, active.id], other)).toHaveProperty('error');
        expect(await deleteDeclarationsByIds([one.id, 'missing-row'], other)).toHaveProperty('error');
        expect(await deleteDeclarationsByIds([one.id, hidden.id], other)).toHaveProperty('error');
        expect(await db.deletedDeclaration.count({ where: { companyId: other } })).toBe(0);
        expect(await db.declaration.count({ where: { companyId: other } })).toBe(4);
        expect(await deleteDeclaration(one.id, other)).toEqual({ success: true });
        expect(await deleteDeclarationsByIds([two.id, two.id, three.id], other)).toEqual({ success: true, count: 2 });
        expect(await db.declaration.count({ where: { id: { in: [active.id, hidden.id] } } })).toBe(2);
        expect(await db.deletedDeclaration.count({ where: { companyId: other } })).toBe(3);
        expect(mocks.access).not.toHaveBeenCalled();
        expect(mocks.details).not.toHaveBeenCalled();
        expect(mocks.list).not.toHaveBeenCalled();
    });

    it('keeps automatic list identity company-local, avoids normalized duplicates and does not merge conflicts', async () => {
        const {loadBackgroundSyncList}=await import('../background-sync-customs');
        const existing=await db.declaration.create({data:{companyId:company,customsId:'  MIXED_GUID  ',mrn:' synth-a ',
            date:oldDate,xmlData:'<ccd><MRN>SYNTH-A</MRN></ccd>'}});
        const late=await db.declaration.create({data:{companyId:company,mrn:' synth-late ',date:oldDate}});
        const collision=await db.declaration.create({data:{companyId:company,customsId:'collision-a',mrn:'SYNTH-C',date:oldDate}});
        const otherCollision=await db.declaration.create({data:{companyId:company,customsId:'collision-b',mrn:'SYNTH-D',date:oldDate}});
        const foreign=await db.declaration.create({data:{companyId:other,customsId:'mixed_guid',mrn:'SYNTH-A',date:oldDate}});
        const row=(guid:string, MRN?:string)=>({guid,MRN,ccd_submitted:'20260103T050000'});
        mocks.list.mockResolvedValue({success:true,data:{md:[
            row('mixed_guid'), row('late-guid','SYNTH-LATE'), row('collision-a','SYNTH-D'),
            row('collision-other','SYNTH-C'), row('mixedXguid','SYNTH-NEW'),
            row('new-conflict','SYNTH-E'), row('NEW-CONFLICT','SYNTH-F'),
            row('new-conflict-1','SYNTH-H'), row('new-conflict-2','synth-h'),
        ]}});
        expect(await loadBackgroundSyncList(company,'2026-01-02','2026-01-04')).toMatchObject({
            ok:true,counts:{added:1,updated:2,skippedDeleted:0},
        });
        expect(await db.declaration.count({where:{companyId:company}})).toBe(5);
        expect(await db.declaration.findUnique({where:{id:existing.id}})).toMatchObject({customsId:'MIXED_GUID',mrn:' synth-a '});
        expect((await db.declaration.findUnique({where:{id:existing.id}}))?.xmlData).toContain('data61_1');
        expect(await db.declaration.findUnique({where:{id:late.id}})).toMatchObject({customsId:'late-guid'});
        for(const unchanged of [collision,otherCollision,foreign]) {
            expect(await db.declaration.findUnique({where:{id:unchanged.id}})).toEqual(unchanged);
        }
        mocks.list.mockResolvedValue({success:true,data:{md:[row('late-guid')]}});
        expect(await loadBackgroundSyncList(company,'2026-01-02','2026-01-04')).toMatchObject({
            ok:true,counts:{added:0,updated:1},
        });
        expect(await db.declaration.count({where:{companyId:company}})).toBe(5);
        expect(mocks.details).not.toHaveBeenCalled();
    });

    it('serializes simultaneous manual/automatic ingestion and preserves an existing unprojected detail', async () => {
        const {loadBackgroundSyncList}=await import('../background-sync-customs');
        const {syncDeclarations}=await import('@/actions/sync');
        const recentFrom=new Date('2026-01-02T00:00:00Z'), recentTo=new Date('2026-01-04T00:00:00Z');
        const makeResponse=(guid:string,mrn:string)=>({success:true,data:{md:[{
            guid,MRN:mrn,ccd_submitted:'20260103T050000',ccd_status:'R',ccd_registered:'20260103T050000',
        }]}});
        await db.syncJob.create({data:{companyId:company,status:'processing',totalChunks60_1:0,dateFrom:recentFrom,dateTo:recentTo}});
        try {
            mocks.list.mockResolvedValueOnce(makeResponse('cross-path_GUID','SYNTH-MRN'));
            mocks.list.mockResolvedValueOnce(makeResponse('CROSS-PATH_guid',' synth-mrn '));
            const outcomes=await Promise.all([
                syncDeclarations('60.1',recentFrom,recentTo),
                loadBackgroundSyncList(company,'2026-01-02','2026-01-04'),
            ]);
            expect(outcomes[0]).toMatchObject({success:true});
            expect(outcomes[1]).toMatchObject({ok:true});
            const rows=await db.declaration.findMany({where:{companyId:company}});
            expect(rows).toHaveLength(1);
            const [row]=rows, detail='<ccd><MRN>SYNTH-MRN</MRN></ccd>';
            await db.declaration.update({where:{id:row.id},data:{xmlData:detail}});
            mocks.list.mockResolvedValueOnce(makeResponse('CROSS-PATH_GUID','SYNTH-MRN'));
            expect(await syncDeclarations('60.1',recentFrom,recentTo)).toMatchObject({success:true,count:0});
            expect(await db.declaration.findUnique({where:{id:row.id}})).toMatchObject({xmlData:detail});
            expect(mocks.details).not.toHaveBeenCalled();
        } finally { await db.syncJob.deleteMany({where:{companyId:company}}); }
    });

    it('does not let restore overwrite or remove a marker for conflicting normalized identifiers', async () => {
        const {runDeclarationRestoreTick}=await import('../declaration-restore-worker');
        const mrn='25UA120000012365U7';
        const stored=await db.declaration.create({data:{companyId:company,customsId:' CASE_GUID ',mrn:'25UA120000012365UX',
            xmlData:'<ccd><MRN>Other declaration</MRN></ccd>',date:oldDate}});
        await marker('restore-normalized-collision',mrn,'case_guid');
        mocks.details.mockResolvedValueOnce(response(mrn,'case_guid'));
        expect(await action.queueDeletedDeclarationRestores({ids:['restore-normalized-collision']})).toMatchObject({success:true,queued:1});
        await runDeclarationRestoreTick();
        expect(await db.declaration.findUnique({where:{id:stored.id}})).toEqual(stored);
        expect(await db.declaration.count({where:{companyId:company}})).toBe(1);
        expect(await db.deletedDeclaration.findUnique({where:{id:'restore-normalized-collision'}})).not.toBeNull();
        expect(await db.declarationRestoreJob.findUnique({where:{deletionId:'restore-normalized-collision'}})).toMatchObject({status:'failed'});
    });

    it('records the deletion atomically; both GUID and MRN guard the archive only in this company', async () => {
        const row = await db.declaration.create({ data: {
            companyId: company, customsId: 'ALPHA-GUID', mrn: '21UA120000012365U7', xmlData: 'must not be retained', date: oldDate,
        } });
        const foreign = await db.declaration.create({ data: { companyId: other, customsId: 'alpha-guid', mrn: '21UA120000012365U7' } });
        expect(await lib.deleteDeclarationsAndRemember(company, owner, { id: { in: [row.id, foreign.id] } }, 2))
            .toEqual({ count: 0, found: false });
        expect(await lib.deleteDeclarationsAndRemember(company, owner, { id: row.id }, 1)).toEqual({ count: 1, found: true });
        expect(await db.declaration.findUnique({ where: { id: row.id } })).toBeNull();
        const saved = await db.deletedDeclaration.findFirstOrThrow({ where: { companyId: company } });
        expect(saved).toMatchObject({ customsId: 'alpha-guid', mrn: '21UA120000012365U7', archiveDate: oldDate });
        expect(saved).not.toHaveProperty('xmlData');
        expect(await db.declaration.findUnique({ where: { id: foreign.id } })).not.toBeNull();
        const repeat = vi.fn();
        expect(await syncGuard.writeSyncedDeclaration(company, { customsId: 'a-fresh-alias', mrn: '21ua120000012365u7' }, repeat)).toEqual({ applied: false });
        expect(await syncGuard.writeSyncedDeclaration(company, { customsId: 'ALPHA-GUID' }, repeat)).toEqual({ applied: false });
        expect(repeat).not.toHaveBeenCalled();
        expect(await lib.findDeletedDeclaration(db, other, saved)).toBeNull();
    });

    it('pins bulk restore to the selected company and rejects revoked access or stale active scope', async () => {
        const first = '25UA120000012365U7';
        const second = '25UA120000012365U8';
        await db.company.update({where:{id:other},data:{customsToken:fakeEncryptedToken}});
        await db.userCompany.create({data:{userId:owner,companyId:other,isActive:true,role:'MEMBER'}});
        await marker('scope-a',first,null,company);
        await marker('scope-b',second,null,other);
        const filter={basis:'deleted' as const};
        const scope={companyId:other,mode:'selected' as const};
        expect(await action.listDeletedDeclarations(undefined,filter,other)).toMatchObject({
            success:true,company:{id:other,name:'Synthetic B'},items:[{id:'scope-b',mrn:second}],totalCount:1,
        });
        expect(await action.queueDeletedDeclarationRestores({ids:['scope-a']},scope)).toMatchObject({success:false});
        expect(await action.queueDeletedDeclarationRestores({filter},{...scope,mode:'active'})).toMatchObject({success:false});
        expect(await action.queueDeletedDeclarationRestores({filter},scope)).toEqual({success:true,queued:1,alreadyQueued:0});
        expect(await db.declarationRestoreJob.findMany({select:{companyId:true,deletionId:true}})).toEqual([{companyId:other,deletionId:'scope-b'}]);
        expect(await db.user.findUniqueOrThrow({where:{id:owner}})).toMatchObject({activeCompanyId:company});
        await db.userCompany.update({where:{userId_companyId:{userId:owner,companyId:other}},data:{isActive:false}});
        expect(await action.listDeletedDeclarations(undefined,filter,other)).toMatchObject({success:false});
        expect(await action.queueDeletedDeclarationRestores({filter},scope)).toMatchObject({success:false});
        const { runDeclarationRestoreTick } = await import('../declaration-restore-worker');
        await runDeclarationRestoreTick();
        expect(mocks.details).not.toHaveBeenCalled();
        expect(await db.deletedDeclaration.count()).toBe(2);
    });

    it('queues and restores only selected MRNs without a browser; failures keep the marker', async () => {
        const good = '25UA120000012365U7';
        const delayed = '25UA120000012365U8';
        await marker('keep-foreign', '25UA120000012365UF', null, other);
        await marker('restore-good', good, null);
        await marker('restore-fail', delayed, 'failed-guid');
        await marker('keep-unselected', '25UA120000012365U9', 'keep-guid');
        const { runDeclarationRestoreTick } = await import('../declaration-restore-worker');
        mocks.details.mockResolvedValueOnce(response(good, 'restored-guid')).mockResolvedValueOnce({ success: false, failure: { status: 503, code: 'TRANSIENT' } });

        expect(await action.queueDeletedDeclarationRestores({ids:['restore-good', 'restore-fail', 'keep-foreign']}))
            .toEqual({ success: true, queued: 2, alreadyQueued: 0 });
        expect(mocks.details).not.toHaveBeenCalled();
        expect(await action.queueDeletedDeclarationRestores({ids:['restore-good']})).toEqual({ success: true, queued: 0, alreadyQueued: 1 });

        // Once queued, it runs even after the person leaves this company in the UI.
        await db.user.update({ where: { id: owner }, data: { activeCompanyId: other } });
        // Pick the successful job first without depending on randomly generated IDs.
        await db.declarationRestoreJob.update({ where: {deletionId:'restore-fail'}, data: {notBefore:new Date(Date.now()+10_000)} });
        await runDeclarationRestoreTick();
        expect(await db.declarationRestoreJob.findUnique({where:{deletionId:'restore-good'}})).toMatchObject({status:'restored',leaseId:null});
        expect(await db.deletedDeclaration.findUnique({where:{id:'restore-good'}})).toBeNull();
        await db.declarationRestoreJob.update({ where: {deletionId:'restore-fail'}, data: {notBefore:new Date(0)} });
        await db.backgroundSyncGate.update({where:{id:'customs'},data:{nextRequestAt:null}});
        await runDeclarationRestoreTick();
        expect(mocks.details.mock.calls).toEqual([[good, 'MRN'], [delayed, 'MRN']]);
        expect(await db.declaration.findFirst({ where: { companyId: company } })).toMatchObject({
            mrn: good, customsId: 'restored-guid', date: new Date('2025-01-31T00:00:00Z'),
        });
        expect(await db.declarationRestoreJob.findUnique({where:{deletionId:'restore-fail'}})).toMatchObject({status:'queued',attempts:1});
        expect((await db.deletedDeclaration.findMany({ orderBy: { id: 'asc' }, select: { id: true } })).map(x => x.id))
            .toEqual(['keep-foreign', 'keep-unselected', 'restore-fail']);
        await db.user.update({ where: { id: owner }, data: { activeCompanyId: company } });
        expect((await action.listDeletedDeclarations())).toMatchObject({success:true,recentRestores:expect.arrayContaining([{id:expect.any(String),mrn:good,status:'restored',updatedAt:expect.any(String),message:null}])});
    });

    it('selects the entire date range beyond the first page, excludes old and foreign rows, and supports both date bases', async () => {
        const recentlyDeleted = new Date('2026-12-06T11:00Z');
        const data = Array.from({length:65}, (_, i) => ({
            id:'range-'+i, companyId:company, mrn:'25UA' + String(i).padStart(14,'0'),
            archiveDate:new Date('2025-02-01T00:00Z'), deletedAt: recentlyDeleted, deletedBy:owner,
        }));
        await db.deletedDeclaration.createMany({data:[...data,
            {...data[0],id:'old',mrn:'22UA00000000000001',archiveDate:new Date('2022-10-21T12:00Z')},
            {...data[0],id:'elsewhere',companyId:other,mrn:'25UA00000000000999'},
            {...data[0],id:'not-live-date',mrn:'25UA00000000000888',deletedAt:new Date('2026-12-04T15:00Z')},
        ]});
        const date = {basis:'deleted' as const,from:'2026-12-06',to:'2026-12-06'};
        const page = await action.listDeletedDeclarations(undefined,date);
        expect(page).toMatchObject({success:true,eligibleCount:65,totalCount:66});
        if(!page.success||!page.nextCursor) throw Error('Missing next page');
        expect(page.items).toHaveLength(50);
        const p2 = await action.listDeletedDeclarations(page.nextCursor,date);
        expect(p2.success && p2.items).toHaveLength(16);
        expect(await action.queueDeletedDeclarationRestores({filter:date})).toEqual({success:true,queued:65,alreadyQueued:0});
        expect(await db.declarationRestoreJob.count()).toBe(65);
        expect(await action.queueDeletedDeclarationRestores({ids:['old']})).toMatchObject({success:false});
        expect(await action.queueDeletedDeclarationRestores({filter:{basis:'archive',from:'2025-02-01',to:'2025-02-01'}}))
            .toEqual({success:true,queued:1,alreadyQueued:65});
        expect(mocks.details).not.toHaveBeenCalled();
    });

    it('does not restore a mismatched provider declaration or when rights change during the request', async () => {
        const { runDeclarationRestoreTick } = await import('../declaration-restore-worker');
        const mrn = '25UA120000012365U7';
        await marker('wrong-response', mrn, 'expected-guid');
        await marker('foreign-marker', '25UA120000012365UF', 'foreign-guid', other);
        const list = await action.listDeletedDeclarations();
        expect(list).toMatchObject({ success: true, items: [{ id: 'wrong-response', eligible: true }] });
        expect(JSON.stringify(list)).not.toContain('expected-guid');
        expect(await action.listDeletedDeclarations('foreign-marker')).toMatchObject({ success: false });
        expect(await action.queueDeletedDeclarationRestores({ids:['wrong-response']})).toMatchObject({success:true,queued:1});
        mocks.details.mockResolvedValueOnce(response('25UA120000012365U8', 'wrong-guid'));
        await runDeclarationRestoreTick();
        expect(await db.declarationRestoreJob.findUnique({where:{deletionId:'wrong-response'}})).toMatchObject({status:'failed'});
        await db.backgroundSyncGate.update({where:{id:'customs'},data:{nextRequestAt:null}});
        expect(await action.queueDeletedDeclarationRestores({ids:['wrong-response']})).toMatchObject({success:true,queued:1});
        mocks.details.mockImplementation(async () => {
            await db.userCompany.update({ where: { userId_companyId: { userId: owner, companyId: company } }, data: { isActive: false } });
            return response(mrn, 'expected-guid');
        });
        await runDeclarationRestoreTick();
        expect(await db.deletedDeclaration.count({ where: { companyId: company } })).toBe(1);
        expect(await db.declaration.count({ where: { companyId: company } })).toBe(0);
    });

    it('defers during provider cooldown without a request or consuming an attempt', async () => {
        const { runDeclarationRestoreTick } = await import('../declaration-restore-worker');
        await marker('backoff-test', '25UA120000012365U7', 'expected-guid');
        await db.backgroundSyncGate.create({ data: { id: 'customs', nextRequestAt: new Date(Date.now() + 60_000) } });
        expect(await action.queueDeletedDeclarationRestores({ids:['backoff-test']})).toMatchObject({success:true,queued:1});
        await runDeclarationRestoreTick();
        expect(mocks.details).not.toHaveBeenCalled();
        expect(await db.declarationRestoreJob.findUnique({where:{deletionId:'backoff-test'}})).toMatchObject({status:'queued',attempts:0});
        expect(await db.deletedDeclaration.count({ where: { companyId: company } })).toBe(1);
    });
});
