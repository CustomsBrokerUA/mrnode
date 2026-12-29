// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let db: typeof import('../db').db;
let worker: typeof import('../background-sync-worker');

const gateway = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), auth: vi.fn() }));
vi.mock('@/auth', () => ({auth:gateway.auth}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('../background-sync-customs', () => ({
    loadBackgroundSyncList: gateway.list,
    loadBackgroundSyncDetail: gateway.detail,
}));

// Run only against an explicitly provisioned, throwaway local PostgreSQL instance.
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost:1/disabled');
const enabled = process.env.MRNODE_BACKGROUND_SYNC_TEST_DB === '1'
    && (url.hostname === '127.0.0.1' || url.hostname === 'localhost') && url.pathname === '/mrnode_bg_test';
const companyId = 'mrnode-background-synthetic-company';
const otherCompanyId = 'mrnode-background-other-synthetic-company';
const fakeToken = 'test-only-encrypted-token-placeholder';
const allowedCode = '0123456789';
const zeroCounts = { received: 0, added: 0, updated: 0, skippedDeleted: 0 };

async function storeGuids(guids: string[]) {
    await db.declaration.createMany({ data: guids.map((guid) => ({
        companyId, customsId: guid, mrn: guid + '-MRN', date: new Date('2026-12-06T11:00:00Z'),
    })) });
}

describe.runIf(enabled)('background worker on isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('../db'));
        worker = await import('../background-sync-worker');
    });
    beforeEach(async () => {
        vi.useRealTimers();
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', companyId);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', undefined);
        vi.resetAllMocks();
        await db.backgroundSyncGate.deleteMany({ where: { id: 'customs' } });
        await db.declaration.deleteMany({ where: { companyId } });
        await db.backgroundSyncActivity.deleteMany({ where: { companyId: { in: [companyId, otherCompanyId] } } });
        await db.company.deleteMany({ where: { id: { in: [companyId, otherCompanyId] } } });
        await db.company.create({ data: { id: companyId, name: 'Synthetic', edrpou: allowedCode, customsToken: fakeToken } });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
    });

    afterEach(() => vi.unstubAllEnvs());

    afterAll(async () => {
        vi.useRealTimers();
        await db.$disconnect();
    });

    it('reads a non-active company journal without switching account context and denies access after revocation', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', companyId + ',' + otherCompanyId);
        const userId = 'synthetic-sync-journal-viewer';
        await db.company.create({ data: {
            id: otherCompanyId, name: 'Synthetic second company', edrpou: '90012100', customsToken: fakeToken,
        } });
        await db.user.create({ data: { id: userId, email: 'sync-journal-fixture@invalid.example', activeCompanyId: companyId } });
        try {
            await db.userCompany.createMany({ data: [
                { userId, companyId, role: 'OWNER' },
                { userId, companyId: otherCompanyId, role: 'VIEWER' },
            ] });
            gateway.auth.mockResolvedValue({ user: { id: userId } });
            await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
            await db.backgroundSyncActivity.create({ data: {
                companyId: otherCompanyId, fromDay: '2026-12-05', toDay: '2026-12-06', checkedAt: new Date(),
                received: 97, added: 1, updated: 96, skippedDeleted: 0,
            } });
            const { GET } = await import('@/app/api/background-sync/route');
            const read = () => GET(new Request('https://example.invalid/api/background-sync?companyId=' + otherCompanyId));
            const { getSyncCompanyOptions } = await import('@/app/dashboard/sync/company-options');
            expect((await getSyncCompanyOptions()).map(row => row.id).sort()).toEqual([companyId, otherCompanyId].sort());
            const before = await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId: otherCompanyId } });
            const response = await read();
            expect(response.status).toBe(200);
            expect(await response.json()).toMatchObject({ activity: [{ received: 97 }] });
            expect(await db.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ activeCompanyId: companyId });
            expect(await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId: otherCompanyId } })).toEqual(before);
            expect(gateway.list).not.toHaveBeenCalled();
            expect(gateway.detail).not.toHaveBeenCalled();

            await db.userCompany.update({
                where: { userId_companyId: { userId, companyId: otherCompanyId } }, data: { isActive: false },
            });
            const forbidden = await read();
            expect(forbidden.status).toBe(403);
            expect(await forbidden.json()).not.toHaveProperty('activity');
            expect(await getSyncCompanyOptions()).toMatchObject([{ id: companyId }]);
        } finally {
            await db.userCompany.deleteMany({ where: { userId } });
            await db.user.delete({ where: { id: userId } });
        }
    });

    it('searches active companies including those without a run, and filters failures on PostgreSQL', async () => {
        const { readBackgroundHealth, normalizeBackgroundHealthQuery } = await import('@/app/dashboard/admin/sync/background-health-data');
        await db.company.update({ where: { id: companyId }, data: { name: 'Тест пошуку 50% Альфа' } });
        await db.company.create({ data: { id: otherCompanyId, name: 'Тест пошуку Бета', edrpou: '90012100' } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        const search = (query: string, onlyFailures = false) =>
            readBackgroundHealth({ page: 1, onlyFailures, query: normalizeBackgroundHealthQuery(query) });

        expect((await search('  пошуку  ')).map(r => r.company.id)).toEqual([companyId, otherCompanyId]);
        expect((await search('01234'))[0]?.company.id).toBe(companyId);
        expect(await search('90012100')).toMatchObject([{ company: { id: otherCompanyId }, state: null }]);
        expect((await search('%')).map(r => r.company.id)).toEqual([companyId]);
        expect(await search('_')).toEqual([]);
        expect(await search('пошуку', true)).toEqual([]);
        await db.backgroundSyncState.update({ where: { companyId }, data: { lastAttemptResult: 'invalid-response' } });
        expect((await search('пошуку', true)).map(r => r.company.id)).toEqual([companyId]);
        await db.company.update({ where: { id: companyId }, data: { deletedAt: new Date() } });
        expect(await search('01234')).toEqual([]);
        expect(await db.backgroundSyncState.count({ where: { companyId } })).toBe(1);
    });

    it('pauses only the requested company, preserves checkpoints and resumes without a browser visit', async () => {
        const { adminSetBackgroundSyncPaused } = await import('@/actions/admin-sync-pause');
        const admin = { id: 'background-pause-admin', email: 'andrii@brokerua.com' };
        await db.user.upsert({ where: { email: admin.email }, create: admin, update: {} });
        const actor = await db.user.findUniqueOrThrow({ where: { email: admin.email }, select: { id: true, email: true } });
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', `${companyId},${otherCompanyId}`);
        await db.company.create({ data: { id: otherCompanyId, name: 'Other fixture', edrpou: '90012100', customsToken: fakeToken } });
        gateway.list.mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        const saved = await db.backgroundSyncDay.findMany({ where: { companyId }, orderBy: { day: 'asc' } });
        expect(saved.length).toBeGreaterThan(0);

        gateway.auth.mockResolvedValue({ user: { ...actor, id: 'not-the-admin' } });
        expect(await adminSetBackgroundSyncPaused(companyId, true)).toHaveProperty('error');
        gateway.auth.mockResolvedValue({ user: actor });
        expect(await adminSetBackgroundSyncPaused(companyId, true)).toEqual({ success: true });
        expect(await adminSetBackgroundSyncPaused(companyId, true)).toEqual({ success: true });
        vi.setSystemTime(new Date('2026-12-08T09:00:00Z'));
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(gateway.list.mock.calls.map(([id]) => id)).toEqual([companyId, otherCompanyId]);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ status: 'paused' });
        expect(await db.backgroundSyncDay.findMany({ where: { companyId }, orderBy: { day: 'asc' } })).toEqual(saved);

        await db.backgroundSyncState.update({ where: { companyId }, data: { nextRunAt: null } });
        await db.backgroundSyncState.update({ where: { companyId: otherCompanyId }, data: { nextRunAt: new Date('2026-12-08T12:00:00Z') } });
        expect(await adminSetBackgroundSyncPaused(companyId, false)).toEqual({ success: true });
        vi.setSystemTime(new Date('2026-12-08T09:01:00Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(3);
        expect(gateway.list.mock.calls.at(-1)?.[0]).toBe(companyId);
        expect(await db.company.findUniqueOrThrow({ where: { id: companyId } })).toMatchObject({ isActive: true, deletedAt: null });
        expect(await db.operationLog.findMany({ where: { companyId }, select: { operation: true } }))
            .toEqual(expect.arrayContaining([
                { operation: 'ADMIN_PAUSE_BACKGROUND_SYNC' }, { operation: 'ADMIN_RESUME_BACKGROUND_SYNC' },
            ]));
        expect(await db.operationLog.count({ where: { companyId } })).toBe(2);
    });

    it('lets a claimed run finish, then preserves its detail queue and next list time during pause', async () => {
        const { adminSetBackgroundSyncPaused } = await import('@/actions/admin-sync-pause');
        const actor = await db.user.upsert({
            where: { email: 'andrii@brokerua.com' },
            create: { id: 'background-pause-admin', email: 'andrii@brokerua.com' }, update: {},
        });
        gateway.auth.mockResolvedValue({ user: { id: actor.id, email: actor.email } });
        await storeGuids(['fixture-guid']);
        await db.userCompany.create({ data: { userId: actor.id, companyId, role: 'MEMBER' } });
        let finish!: (value: { ok: true; guids: string[]; counts: typeof zeroCounts }) => void;
        let started!: () => void;
        const ready = new Promise<void>(resolve => { started = resolve; });
        gateway.list.mockImplementationOnce(() => {
            started();
            return new Promise(resolve => { finish = resolve; });
        });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        const tick = worker.runBackgroundSyncTick();
        await Promise.race([ready, tick.then(() => { throw Error('Expected a claimed list task'); })]);
        try {
            expect(await adminSetBackgroundSyncPaused(companyId, true)).toEqual({ success: true });
        } finally {
            finish({ ok: true, guids: ['fixture-guid'], counts: zeroCounts });
            await tick;
        }
        const saved = await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId } });
        expect(saved.pausedAt).not.toBeNull();
        expect(saved.lastCompletedAt).not.toBeNull();
        expect(await db.backgroundSyncActivity.count({ where: { companyId } })).toBe(1);
        expect(await db.backgroundSyncDetail.count({ where: { companyId } })).toBe(1);
        expect(await db.declaration.count({ where: { companyId } })).toBe(1);
        expect(await db.userCompany.findFirst({ where: { companyId } })).toMatchObject({ role: 'MEMBER', isActive: true });
        await worker.runBackgroundSyncTick();
        expect(gateway.detail).not.toHaveBeenCalled();

        // Resume does not erase the last failure or bypass any provider delay.
        const future = new Date('2026-12-08T10:00:00Z');
        await db.backgroundSyncState.update({
            where: { companyId }, data: { blockedReason: 'CUSTOMS_ACCESS', nextRunAt: future },
        });
        expect(await adminSetBackgroundSyncPaused(companyId, false)).toEqual({ success: true });
        expect(await db.backgroundSyncState.findUnique({ where: { companyId } })).toMatchObject({
            pausedAt: null, blockedReason: 'CUSTOMS_ACCESS', nextRunAt: future, nextListAt: saved.nextListAt,
        });
    });

    it.each([
        [{ status: 429, code: 'RATE_LIMIT', retryAfter: 1800 }, 'rate-limit', 'waiting'],
        [{ code: 'TIMEOUT' }, 'transient', 'waiting'],
        [{ status: 403, code: 'FORBIDDEN', origin: 'http' }, 'auth-denied', 'blocked'],
        [{ status: 401, code: 'AUTH', origin: 'http' }, 'auth-denied', 'blocked'],
        [{ status: 400, code: 'INVALID_REQUEST', origin: 'http' }, 'request-rejected', 'waiting'],
        [{ status: 400, code: 'REQUEST_FORMAT', origin: 'http' }, 'request-format', 'waiting'],
        [{ status: 400, code: 'REQUEST_MESSAGEBODY_FORMAT', origin: 'http' }, 'request-messagebody-format', 'waiting'],
        [{ status: 400, code: 'REQUEST_TYPE_UNSUPPORTED', origin: 'http' }, 'request-type-unsupported', 'waiting'],
        [{ status: 400, code: 'RATE_LIMIT', origin: 'http' }, 'rate-limit-provider-400', 'waiting'],
        [{ status: 400, code: 'INITIATOR_NOT_REGISTERED', origin: 'http' }, 'initiator-not-registered', 'waiting'],
        [{ code: 'TRANSIENT', origin: 'processing' }, 'transient', 'waiting'],
        [{ code: 'AUTH' }, 'credential', 'blocked'],
        [{ code: 'INVALID_RESPONSE' }, 'invalid-response', 'waiting'],
        [{ code: 'SYNTHETIC_PRIVATE_UPSTREAM_VALUE' }, 'unknown', 'waiting'],
    ] as const)('exposes only a safe attempt category and resets it on credential change (%j)', async (failure, result, status) => {
        const now = new Date();
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ lastAttempt: null });
        gateway.list.mockResolvedValueOnce({ ok: false, failure });
        await worker.runBackgroundSyncTick();
        const snapshot = await worker.getBackgroundSyncStatus(companyId);
        expect(snapshot).toMatchObject({
            status, lastSuccessfulCheckAt: null, lastAttempt: { at: now, kind: 'list', result },
        });
        expect(JSON.stringify(snapshot)).not.toContain(failure.code);
        expect(JSON.stringify(snapshot)).not.toContain(fakeToken);
        const evidence = await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId },
            select: { lastAttemptOrigin: true, lastAttemptHttpStatus: true },
        });
        const origin = 'origin' in failure ? failure.origin : null;
        expect(evidence).toEqual({ lastAttemptOrigin: origin,
            lastAttemptHttpStatus: origin === 'http' && 'status' in failure ? failure.status : null,
        });

        expect(await worker.getBackgroundSyncStatus(otherCompanyId)).toEqual({ enabled: false });
        if (status === 'blocked') expect(snapshot).toMatchObject({ nextCheckNotBefore: null });
        if (result === 'rate-limit') expect(snapshot).toMatchObject({ nextCheckNotBefore: new Date(now.getTime() + 1800000) });
        await db.company.update({ where: { id: companyId }, data: { customsToken: 'new-synthetic-credential' } });
        await worker.recordBackgroundSyncPresence(companyId, 'new-synthetic-credential');
        expect(await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId },
            select: { lastAttemptOrigin: true, lastAttemptHttpStatus: true },
        })).toEqual({ lastAttemptOrigin: null, lastAttemptHttpStatus: null });
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ lastAttempt: null });
    });

    it('queues detail for a selected non-active company and stops on revocation before transport', async () => {
        vi.stubEnv('MRNODE_MANUAL_DETAIL_REQUEST_ENABLED','1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', companyId + ',' + otherCompanyId);
        const userId = 'fixture-selected-manual-member';
        const email = 'selected-manual@invalid.example';
        const now = new Date();
        const name = 'Synthetic detail company B';
        await db.company.create({data:{id:otherCompanyId, name, edrpou:'90012100', customsToken:fakeToken,
            updatedAt:new Date(now.getTime()-300_000)}});
        await db.user.create({data:{id:userId,email,activeCompanyId:companyId,companies:{create:[
            {companyId,role:'OWNER'}, {companyId:otherCompanyId,role:'MEMBER'},
        ]}}});
        gateway.auth.mockResolvedValue({user:{id:userId,email}});
        try {
            await worker.recordBackgroundSyncPresence(otherCompanyId,fakeToken);
            await db.backgroundSyncState.update({where:{companyId:otherCompanyId}, data:{nextListAt:new Date(now.getTime()+7_200_000)}});
            await db.backgroundSyncActivity.create({data:{companyId:otherCompanyId,fromDay:'2026-12-06',toDay:'2026-12-06',
                checkedAt:now,received:0,added:0,updated:0,skippedDeleted:0}});
            const oldId='fixture-manual-old-scope', selectedId='fixture-manual-selected-scope';
            await db.declaration.createMany({data:[{id:oldId,companyId},{id:selectedId,companyId:otherCompanyId}]
                .map(data=>({...data,customsId:'TEST-GUID',mrn:'SAME-TEST-MRN',status:'CLEARED',date:now,xmlData:'{"data60_1":{}}'}))});
            const {listMissingAutomaticDetails,queueSingleAutomaticDetail}=await import('@/actions/manual-background-detail');
            expect(await listMissingAutomaticDetails('same-test-mrn',otherCompanyId)).toEqual({
                companyId:otherCompanyId, companyName:name, needsToken:false, items:[{id:selectedId,mrn:'SAME-TEST-MRN'}],
            });
            expect(await queueSingleAutomaticDetail(otherCompanyId,oldId,'selected')).toMatchObject({ok:false});
            expect(await queueSingleAutomaticDetail(otherCompanyId,selectedId)).toMatchObject({ok:false});
            expect(await queueSingleAutomaticDetail(otherCompanyId,selectedId,'selected')).toEqual({ok:true,status:'queued'});
            expect(await db.backgroundSyncDetail.findMany({select:{companyId:true,guid:true,requestedBy:true}})).toEqual([
                {companyId:otherCompanyId,guid:'TEST-GUID',requestedBy:userId},
            ]);
            expect(await db.user.findUniqueOrThrow({where:{id:userId}})).toMatchObject({activeCompanyId:companyId});
            await db.userCompany.update({where:{userId_companyId:{userId,companyId:otherCompanyId}},data:{role:'VIEWER'}});
            expect(await listMissingAutomaticDetails('',otherCompanyId)).toBeNull();
            expect(await queueSingleAutomaticDetail(otherCompanyId,selectedId,'selected')).toMatchObject({ok:false});
            await worker.runBackgroundSyncTick();
            expect(gateway.detail).not.toHaveBeenCalled();
            expect(await db.backgroundSyncDetail.count({where:{companyId:otherCompanyId}})).toBe(0);
        } finally {
            await db.declaration.deleteMany({where:{companyId:otherCompanyId}});
            await db.userCompany.deleteMany({where:{userId}});
            await db.user.delete({where:{id:userId}});
        }
    });

    it('lets a MEMBER request one missing entry, preserves automatic provenance, and safely handles revocation and provider wait', async () => {
        vi.stubEnv('MRNODE_MANUAL_DETAIL_REQUEST_ENABLED','1');
        const userId = 'fixture-manual-member';
        const now = new Date();
        await db.company.update({where:{id:companyId},data:{updatedAt:new Date(now.getTime()-300_000)}});
        await db.user.create({data:{id:userId,email:'synthetic@invalid.example',passwordHash:'fixture',activeCompanyId:companyId,
            companies:{create:{companyId,role:'MEMBER'}}}});
        gateway.auth.mockResolvedValue({user:{id:userId,email:'synthetic@invalid.example'}});
        await db.backgroundSyncActivity.create({data:{companyId,fromDay:'2026-12-06',toDay:'2026-12-06',
            checkedAt:now,received:0,added:0,updated:0,skippedDeleted:0}});
        await worker.recordBackgroundSyncPresence(companyId,fakeToken);
        await db.backgroundSyncState.update({where:{companyId},data:{nextListAt:new Date(now.getTime()+7_200_000)}});
        const {listMissingAutomaticDetails,queueSingleAutomaticDetail}=await import('@/actions/manual-background-detail');
        const [a,b,c]=['first','second','stored'].map(key=>'fixture-manual-'+key);
        try {
            for (const id of [a,b,c]) await db.declaration.create({data:{id,companyId,customsId:id,mrn:id,
                status:'CLEARED',date:now,xmlData:id===c?'<ccd><ccd_status>R</ccd_status></ccd>':'{"data60_1":{}}'}});
            expect(await listMissingAutomaticDetails()).toMatchObject({companyId,items:[{id:a},{id:b}],needsToken:false});
            expect(await listMissingAutomaticDetails(b.toUpperCase())).toMatchObject({items:[{id:b}]});
            const duplicateId='fixture-duplicate-guid';
            await db.declaration.create({data:{id:duplicateId,companyId,customsId:a.toUpperCase(),mrn:'fixture-other-mrn',
                status:'CLEARED',date:now,xmlData:'<ccd/>'}});
            expect(await queueSingleAutomaticDetail(companyId,a)).toMatchObject({ok:false,message:expect.stringContaining('кілька записів')});
            expect(await listMissingAutomaticDetails(a)).toMatchObject({companyId,items:[]});
            await db.declaration.delete({where:{id:duplicateId}});

            expect(await queueSingleAutomaticDetail(otherCompanyId,a)).toMatchObject({ok:false});
            expect(await queueSingleAutomaticDetail(companyId,c)).toMatchObject({ok:false});
            await db.backgroundSyncDetail.create({data:{companyId,guid:b,priorityDay:'2026-12-06',retryAt:now}});
            expect(await queueSingleAutomaticDetail(companyId,b)).toEqual({ok:true,status:'already-queued'});
            expect((await db.backgroundSyncDetail.findUnique({where:{companyId_guid:{companyId,guid:b}}}))?.requestedBy).toBeNull();
            await db.backgroundSyncDetail.delete({where:{companyId_guid:{companyId,guid:b}}});
            expect(await queueSingleAutomaticDetail(companyId,a)).toEqual({ok:true,status:'queued'});
            expect(await queueSingleAutomaticDetail(companyId,a)).toEqual({ok:true,status:'already-queued'});
            expect(await queueSingleAutomaticDetail(companyId,b)).toMatchObject({ok:false});
            await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{role:'VIEWER'}});
            expect(await listMissingAutomaticDetails()).toBeNull();
            expect(await queueSingleAutomaticDetail(companyId,b)).toMatchObject({ok:false});
            await worker.runBackgroundSyncTick();
            expect(gateway.detail).not.toHaveBeenCalled();
            expect(await db.backgroundSyncDetail.count()).toBe(0);
            await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{role:'MEMBER'}});
            vi.setSystemTime(new Date(now.getTime()+16*60_000));
            expect(await queueSingleAutomaticDetail(companyId,b)).toEqual({ok:true,status:'queued'});
            gateway.detail.mockResolvedValue({ok:false,failure:{code:'RATE_LIMIT',status:429,retryAfter:120}});
            await worker.runBackgroundSyncTick();
            expect(gateway.detail).toHaveBeenCalledExactlyOnceWith(companyId,b,{
                requestedBy:userId,credentialVersion:createHash('sha256').update(fakeToken).digest('hex'),
                companyUpdatedAt:new Date(now.getTime()-300_000),
            });
            expect((await db.backgroundSyncGate.findUnique({where:{id:'customs'}}))?.nextRequestAt?.getTime())
                .toBeGreaterThanOrEqual(Date.now()+120_000);
            await worker.runBackgroundSyncTick();
            expect(gateway.detail).toHaveBeenCalledTimes(1);
        } finally {
            await db.userCompany.deleteMany({where:{userId}});
            await db.user.delete({where:{id:userId}});
        }
    });

    it('does not create state or select durable jobs when the allowlist is absent or empty', async () => {
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        const before = await db.backgroundSyncState.findUnique({ where: { companyId } });
        expect(before?.nextRunAt).not.toBeNull();
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', ' , ');
        await worker.recordBackgroundSyncPresence(companyId, 'another-test-only-token');
        await worker.runBackgroundSyncTick();
        expect(await worker.getBackgroundSyncStatus(companyId)).toEqual({ enabled: false });
        expect(gateway.list).not.toHaveBeenCalled();
        expect(gateway.detail).not.toHaveBeenCalled();
        expect(await db.backgroundSyncGate.count()).toBe(0);
        expect(await db.backgroundSyncState.findUnique({ where: { companyId } })).toEqual(before);
    });

    it.each(['id', 'code'])('selects the exact pilot company by %s even if a non-pilot durable job is due earlier', async (mode) => {
        if (mode === 'code') {
            vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
            vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', `* , ${allowedCode}`);
        }
        const older = new Date(Date.now() - 60_000);
        await db.company.create({ data: { id: otherCompanyId, name: 'Other Synthetic', edrpou: '99999998', customsToken: fakeToken } });
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        expect(await db.backgroundSyncState.findUnique({ where: { companyId: otherCompanyId } })).toBeNull();
        await db.backgroundSyncState.create({ data: {
            companyId: otherCompanyId,
            lastSeenAt: older,
            nextRunAt: older,
            credentialVersion: createHash('sha256').update(fakeToken).digest('hex'),
        } });
        const otherBefore = await db.backgroundSyncState.findUnique({ where: { companyId: otherCompanyId } });
        gateway.list.mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);
        expect(await db.backgroundSyncState.findUnique({ where: { companyId: otherCompanyId } })).toEqual(otherBefore);
        expect(await worker.getBackgroundSyncStatus(otherCompanyId)).toEqual({ enabled: false });
        expect(await db.backgroundSyncDay.count({ where: { companyId: otherCompanyId } })).toBe(0);
    });

    it('runs two due companies in turn without parallel Customs calls or cross-company writes', async () => {
        await db.company.create({ data: { id: otherCompanyId, name: 'Other Synthetic', edrpou: '99999998', customsToken: fakeToken } });
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', [companyId, otherCompanyId].join(','));
        await worker.recordBackgroundSyncPresence(companyId, fakeToken, new Date('2026-12-06T11:59:00Z'));
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        gateway.list.mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });

        await Promise.all([worker.runBackgroundSyncTick(), worker.runBackgroundSyncTick()]);
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);
        expect(await db.backgroundSyncDay.count({ where: { companyId: otherCompanyId } })).toBe(0);

        vi.setSystemTime(new Date('2026-12-06T12:00:02Z'));
        await Promise.all([worker.runBackgroundSyncTick(), worker.runBackgroundSyncTick()]);
        expect(gateway.list).toHaveBeenCalledTimes(2);
        expect(gateway.list).toHaveBeenLastCalledWith(otherCompanyId, '2026-11-30', '2026-12-06', []);
        for (const id of [companyId, otherCompanyId]) {
            expect(await db.backgroundSyncDay.count({ where: { companyId: id, verifiedAt: { not: null } } })).toBe(7);
            expect(await db.backgroundSyncActivity.count({ where: { companyId: id } })).toBe(1);
        }
    });

    it('holds the shared request budget for both companies after Customs asks to wait', async () => {
        await db.company.create({ data: { id: otherCompanyId, name: 'Other Synthetic', edrpou: '99999998', customsToken: fakeToken } });
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', [companyId, otherCompanyId].join(','));
        await worker.recordBackgroundSyncPresence(companyId, fakeToken, new Date('2026-12-06T11:59:00Z'));
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        gateway.list.mockResolvedValueOnce({ ok: false, failure: { status: 429, code: 'RATE_LIMIT', retryAfter: 1200 } })
            .mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });

        await worker.runBackgroundSyncTick();
        vi.setSystemTime(new Date('2026-12-06T12:19:59Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);
        expect(await db.backgroundSyncDay.count({ where: { verifiedAt: { not: null } } })).toBe(0);

        vi.setSystemTime(new Date('2026-12-06T12:20:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(2);
        expect(await db.backgroundSyncDay.count({ where: { verifiedAt: { not: null } } })).toBe(7);
    });

    it('expires at the pilot deadline without claiming an existing due job', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', allowedCode);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2026-12-06T12:00:01.000Z');
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        const before = await db.backgroundSyncState.findUnique({ where: { companyId } });
        expect(before?.nextRunAt).not.toBeNull();

        vi.setSystemTime(new Date('2026-12-06T12:00:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).not.toHaveBeenCalled();
        expect(gateway.detail).not.toHaveBeenCalled();
        expect(await db.backgroundSyncGate.count()).toBe(0);
        expect(await db.backgroundSyncState.findUnique({ where: { companyId } })).toEqual(before);
        expect(await worker.getBackgroundSyncStatus(companyId)).toEqual({ enabled: false });
    });

    it('skips a matching code if the company becomes inactive or deleted', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', allowedCode);
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        expect(await db.backgroundSyncState.count({ where: { companyId } })).toBe(1);
        for (const data of [{ isActive: false }, { isActive: true, deletedAt: new Date() }]) {
            await db.company.update({ where: { id: companyId }, data });
            await worker.runBackgroundSyncTick();
            expect(await worker.getBackgroundSyncStatus(companyId)).toEqual({ enabled: false });
        }
        expect(gateway.list).not.toHaveBeenCalled();
        expect(gateway.detail).not.toHaveBeenCalled();
        expect(await db.backgroundSyncGate.count()).toBe(0);
    });

    it('deduplicates browser presence, persists the first week and resumes missing details after an expired lease', async () => {
        await storeGuids(['SYNTH-GUID']);
        gateway.list.mockResolvedValue({ ok: true, guids: ['SYNTH-GUID', 'SYNTH-GUID'], counts: { ...zeroCounts, received: 2, added: 1 } });
        gateway.detail.mockResolvedValue({ ok: true, outcome: 'stored' });
        await Promise.all([
            worker.recordBackgroundSyncPresence(companyId, fakeToken),
            worker.recordBackgroundSyncPresence(companyId, fakeToken),
        ]);
        expect(gateway.list).not.toHaveBeenCalled();
        await Promise.all([worker.runBackgroundSyncTick(), worker.runBackgroundSyncTick()]);
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);
        expect(await db.backgroundSyncDay.count({ where: { companyId, verifiedAt: { not: null } } })).toBe(7);
        expect(await db.backgroundSyncDetail.count({ where: { companyId } })).toBe(1);
        await db.backgroundSyncGate.update({
            where: { id: 'customs' },
            data: { leaseId: 'terminated-worker', leaseUntil: new Date('2026-12-06T12:01:30Z'), activeCompanyId: companyId },
        });
        await worker.runBackgroundSyncTick();
        expect(gateway.detail).not.toHaveBeenCalled();
        vi.setSystemTime(new Date('2026-12-06T12:01:31Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.detail).toHaveBeenCalledExactlyOnceWith(companyId, 'SYNTH-GUID');
        expect(await db.backgroundSyncDetail.count({ where: { companyId } })).toBe(0);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({
            lastCompletedAt: new Date('2026-12-06T12:01:31Z'),
            lastSuccessfulCheckAt: new Date('2026-12-06T12:00:00Z'),
            activity: [{ fromDay: '2026-11-30', toDay: '2026-12-06', checkedAt: new Date('2026-12-06T12:00:00Z'),
                received: 2, added: 1, updated: 0, skippedDeleted: 0 }],
        });
    });

    it('wakes a sleeping company on return, respects both list limits, then downloads the new detail', async () => {
        const now = new Date();
        const far = new Date('2026-12-06T18:34:00Z');
        const listBudget = new Date('2026-12-06T12:15:00Z');
        const providerBudget = new Date('2026-12-06T12:20:00Z');
        await worker.recordBackgroundSyncPresence(companyId, fakeToken, new Date('2026-12-06T11:29:00Z'));
        await db.backgroundSyncState.update({
            where: { companyId }, data: { nextRunAt: far, nextListAt: listBudget },
        });
        await db.backgroundSyncGate.create({ data: { id: 'customs', nextRequestAt: providerBudget } });
        await storeGuids(['RETURN-GUID']);
        gateway.list.mockResolvedValue({ ok: true, guids: ['RETURN-GUID'], counts: { ...zeroCounts, added: 1 } });
        gateway.detail.mockResolvedValue({ ok: true, outcome: 'stored' });

        await Promise.all([
            worker.recordBackgroundSyncPresence(companyId, fakeToken),
            worker.recordBackgroundSyncPresence(companyId, fakeToken),
        ]);
        expect(await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId } }))
            .toMatchObject({ nextRunAt: now, nextListAt: listBudget, lastSeenAt: now });
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ nextCheckNotBefore: providerBudget });
        await worker.runBackgroundSyncTick();
        expect(gateway.list).not.toHaveBeenCalled();
        expect(gateway.detail).not.toHaveBeenCalled();

        vi.setSystemTime(providerBudget);
        await Promise.all([worker.runBackgroundSyncTick(), worker.runBackgroundSyncTick()]);
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);
        expect(await db.backgroundSyncDetail.count({ where: { companyId } })).toBe(1);
        vi.setSystemTime(new Date('2026-12-06T12:20:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        expect(gateway.detail).toHaveBeenCalledExactlyOnceWith(companyId, 'RETURN-GUID');
        expect(await db.backgroundSyncDetail.count({ where: { companyId } })).toBe(0);
    });

    it('downloads a due detail before the list budget unlocks, without touching a deferred detail', async () => {
        const now = new Date();
        const far = new Date('2026-12-06T18:34:00Z');
        const listBudget = new Date('2026-12-06T12:15:00Z');
        await worker.recordBackgroundSyncPresence(companyId, fakeToken, new Date('2026-12-06T11:00:00Z'));
        await db.backgroundSyncState.update({ where: { companyId }, data: { nextRunAt: far, nextListAt: listBudget } });
        await db.backgroundSyncDetail.createMany({ data: [
            { companyId, guid: 'DUE-DETAIL', priorityDay: '2026-12-06', retryAt: now },
            { companyId, guid: 'DEFERRED-DETAIL', priorityDay: '2026-12-06', retryAt: far },
        ] });
        gateway.detail.mockResolvedValue({ ok: true, outcome: 'stored' });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(gateway.detail).toHaveBeenCalledExactlyOnceWith(companyId, 'DUE-DETAIL');
        expect(gateway.list).not.toHaveBeenCalled();
        expect(await db.backgroundSyncDetail.findMany({ where: { companyId } }))
            .toMatchObject([{ guid: 'DEFERRED-DETAIL', retryAt: far }]);
        expect(await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId } }))
            .toMatchObject({ nextListAt: listBudget });
    });

    it('does not pull wakes forward on ordinary heartbeats or for paused or blocked companies', async () => {
        const far = new Date('2026-12-06T18:34:00Z');
        const offline = new Date('2026-12-06T11:00:00Z');
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await db.backgroundSyncState.update({ where: { companyId }, data: { nextRunAt: far } });
        vi.setSystemTime(new Date('2026-12-06T12:05:00Z'));
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        expect(await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId } }))
            .toMatchObject({ nextRunAt: far, lastSeenAt: new Date() });

        for (const state of [
            { pausedAt: offline, blockedReason: null },
            { pausedAt: null, blockedReason: 'CUSTOMS_ACCESS' },
        ]) {
            await db.backgroundSyncState.update({ where: { companyId }, data: { ...state, lastSeenAt: offline } });
            await worker.recordBackgroundSyncPresence(companyId, fakeToken);
            await worker.runBackgroundSyncTick();
            expect(await db.backgroundSyncState.findUniqueOrThrow({ where: { companyId } }))
                .toMatchObject({ ...state, nextRunAt: far });
        }
        expect(gateway.list).not.toHaveBeenCalled();
        expect(gateway.detail).not.toHaveBeenCalled();
    });

    it('uses persisted backoff after throttling, then checkpoints an empty successful range', async () => {
        gateway.list.mockResolvedValueOnce({ ok: false, failure: { status: 429, code: 'RATE_LIMIT', retryAfter: 1200 } })
            .mockResolvedValueOnce({ ok: true, guids: [], counts: zeroCounts });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(await db.backgroundSyncDay.count({ where: { companyId, verifiedAt: { not: null } } })).toBe(0);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ lastSuccessfulCheckAt: null, activity: [] });
        expect((await db.backgroundSyncGate.findUnique({ where: { id: 'customs' } }))?.nextRequestAt?.toISOString()).toBe('2026-12-06T12:20:00.000Z');
        vi.setSystemTime(new Date('2026-12-06T12:19:59Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        vi.setSystemTime(new Date('2026-12-06T12:20:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(2);
        expect(await db.backgroundSyncDay.count({ where: { companyId, verifiedAt: { not: null } } })).toBe(7);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({
            lastSuccessfulCheckAt: new Date('2026-12-06T12:20:01Z'),
            lastAttempt: { at: new Date('2026-12-06T12:20:01Z'), kind: 'list', result: 'ok' },
            activity: [{ fromDay: '2026-11-30', toDay: '2026-12-06', checkedAt: new Date('2026-12-06T12:20:01Z'), ...zeroCounts }],
        });
    });

    it('retains prior coverage after a failed late-arrival recheck, obeys budget, then queues newly found details', async () => {
        const now = new Date('2026-12-06T12:00:00Z');
        const priorVerifiedAt = new Date('2026-12-03T11:00:00Z');
        const olderDay = '2026-11-28';
        await storeGuids(['SYNTH-LATE-GUID']);
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await db.backgroundSyncState.update({
            where: { companyId },
            data: { lastSeenAt: new Date('2026-12-06T11:00:00Z'), lastRecentAt: now, lastListKind: 'history' },
        });
        const days = ['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01', '2026-11-30'];
        await db.backgroundSyncDay.createMany({ data: [
            ...days.map((day, index) => ({ companyId, day, closed: index > 0, verifiedAt: now })),
            { companyId, day: olderDay, closed: true, verifiedAt: priorVerifiedAt },
        ] });
        gateway.list.mockResolvedValueOnce({ ok: false, failure: { status: 500, code: 'TRANSIENT' } })
            .mockResolvedValueOnce({ ok: true, guids: [], counts: zeroCounts })
            .mockResolvedValueOnce({ ok: true, guids: ['SYNTH-LATE-GUID'], counts: { ...zeroCounts, received: 1, added: 1 } });
        const before = await worker.getBackgroundSyncStatus(companyId);
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, olderDay, olderDay, []);
        const where = { companyId_day: { companyId, day: olderDay } };
        expect(await db.backgroundSyncDay.findUnique({ where })).toMatchObject({
            verifiedAt: priorVerifiedAt, closed: true, attempts: 1, retryAt: new Date('2026-12-06T12:01:00Z'),
        });
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({
            pendingDays: 'pendingDays' in before ? before.pendingDays : undefined, refreshRetryDays: 1,
        });
        vi.setSystemTime(new Date('2026-12-06T12:01:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        vi.setSystemTime(new Date('2026-12-06T12:15:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(2);
        vi.setSystemTime(new Date('2026-12-06T12:30:02Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenNthCalledWith(3, companyId, olderDay, olderDay, []);
        expect(await db.backgroundSyncDay.findUnique({ where })).toMatchObject({
            verifiedAt: new Date('2026-12-06T12:30:02Z'), closed: true, attempts: 0, retryAt: null,
        });
        expect(await db.backgroundSyncDetail.count({ where: { companyId, guid: 'SYNTH-LATE-GUID' } })).toBe(1);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ refreshRetryDays: 0 });
    });

    it('keeps the latest 100 journal entries and exposes metadata for only the pilot company', async () => {
        const checkedAt = new Date('2026-12-05T12:00:00Z');
        const fixture = { fromDay: '2026-12-05', toDay: '2026-12-05', checkedAt, ...zeroCounts };
        await db.company.create({ data: { id: otherCompanyId, name: 'Other Synthetic', edrpou: '99999998', customsToken: fakeToken } });
        await db.backgroundSyncActivity.createMany({ data: [
            ...Array.from({ length: 101 }, (_, i) => ({ ...fixture, companyId, id: 'synthetic-activity-' + String(i).padStart(3, '0') })),
            { ...fixture, companyId: otherCompanyId, id: 'other-activity', received: 100 },
        ] });
        gateway.list.mockResolvedValueOnce({ ok: true, guids: [], counts: { received: 3, added: 1, updated: 1, skippedDeleted: 1 } })
            .mockResolvedValueOnce({ ok: false, failure: { status: 500, code: 'TRANSIENT' } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(await db.backgroundSyncActivity.count({ where: { companyId } })).toBe(100);
        expect(await db.backgroundSyncActivity.count({ where: { companyId: otherCompanyId } })).toBe(1);
        const before = await worker.getBackgroundSyncStatus(companyId);
        expect(before.activity).toHaveLength(12);
        expect(before.activity?.[0]).toEqual({
            fromDay: '2026-11-30', toDay: '2026-12-06', checkedAt: new Date('2026-12-06T12:00:00Z'),
            received: 3, added: 1, updated: 1, skippedDeleted: 1,
        });
        expect(before.activity?.slice(1).every((item) => item.received === 0 && !('id' in item) && !('companyId' in item))).toBe(true);
        vi.setSystemTime(new Date('2026-12-06T12:15:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(2);
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({
            activity: before.activity, lastSuccessfulCheckAt: before.lastSuccessfulCheckAt,
        });
    });

    it('does not requeue a removed GUID or declarations with either kind of normalized deletion marker', async () => {
        await storeGuids(['SYNTH-REMOVED', 'SYNTH-KEEP', 'SYNTH-BLOCK-GUID', 'SYNTH-BLOCK-MRN']);
        gateway.list.mockImplementationOnce(async () => {
            await db.declaration.deleteMany({ where: { companyId, customsId: 'SYNTH-REMOVED' } });
            const marker = { companyId, archiveDate: new Date('2026-12-06T11:00:00Z'), deletedBy: 'synthetic-user' };
            await db.deletedDeclaration.createMany({ data: [
                { ...marker, customsId: 'synth-block-guid' },
                { ...marker, mrn: 'SYNTH-BLOCK-MRN-MRN' },
            ] });
            return { ok: true, guids: ['SYNTH-REMOVED', 'SYNTH-KEEP', 'SYNTH-BLOCK-GUID', 'SYNTH-BLOCK-MRN'],
                counts: { ...zeroCounts, received: 4 } };
        });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(await db.backgroundSyncDetail.findMany({ where: { companyId }, select: { guid: true } }))
            .toEqual([{ guid: 'SYNTH-KEEP' }]);
    });

    it('distinguishes a failed details request from an untouched pending one', async () => {
        await storeGuids(['SYNTH-A', 'SYNTH-B']);
        gateway.list.mockResolvedValue({ ok: true, guids: ['SYNTH-A', 'SYNTH-B'], counts: { ...zeroCounts, received: 2, added: 2 } });
        gateway.detail.mockResolvedValue({ ok: false, failure: { status: 403, code: 'ACCESS_DENIED' } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({ pendingDetails: 2, failedDetails: 0 });
        vi.setSystemTime(new Date('2026-12-06T12:01:00Z'));
        await worker.runBackgroundSyncTick();
        expect(await worker.getBackgroundSyncStatus(companyId)).toMatchObject({
            status: 'blocked', pendingDetails: 2, failedDetails: 1,
            lastSuccessfulCheckAt: new Date('2026-12-06T12:00:00Z'),
        });
    });

    it('includes companies with a token even with an unset or false legacy setting and stops when the token is removed', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        await db.company.update({ where: { id: companyId }, data: { syncSettings: { autoSyncEnabled: false } } });
        await db.company.create({ data: { id: otherCompanyId, name: 'Other Synthetic', edrpou: '99999998', customsToken: fakeToken } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken, new Date('2026-12-06T11:59:00Z'));
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        expect(await db.backgroundSyncState.count()).toBe(2);
        gateway.list.mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);
        await db.company.update({ where: { id: otherCompanyId }, data: { customsToken: null } });
        vi.setSystemTime(new Date('2026-12-06T12:00:02Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        expect(await worker.getBackgroundSyncStatus(otherCompanyId)).toEqual({ enabled: false });
    });

    it('skips an already queued demo-only company and still processes mixed membership', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        await db.company.create({ data: { id: otherCompanyId, name: 'Synthetic control company', edrpou: '99999998', customsToken: fakeToken } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken, new Date('2026-12-06T11:59:00Z'));
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        const demo = await db.user.create({ data: { email: 'test@gmail.com' } });
        const regular = await db.user.create({ data: { email: 'fixture-owner@example.invalid' } });
        try {
            await db.userCompany.createMany({ data: [
                { userId: demo.id, companyId, role: 'OWNER' },
                { userId: demo.id, companyId: otherCompanyId, role: 'VIEWER' },
                { userId: regular.id, companyId: otherCompanyId, role: 'OWNER' },
            ] });
            gateway.list.mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });
            await worker.runBackgroundSyncTick();
            expect(gateway.list).toHaveBeenCalledExactlyOnceWith(otherCompanyId, '2026-11-30', '2026-12-06', []);
            expect(gateway.detail).not.toHaveBeenCalled();
            expect(await db.backgroundSyncState.findUnique({ where: { companyId } })).toBeTruthy();
            expect(await worker.getBackgroundSyncStatus(companyId)).toEqual({ enabled: false });
        } finally {
            await db.user.deleteMany({ where: { id: { in: [demo.id, regular.id] } } });
        }
    });

    it('starts the rollout only for opted-in companies and skips durable jobs after opt-out', async () => {
        // No dependency on the expired allowlist, nor implied consent from an existing token.
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2026-12-05T00:00:00Z');
        await db.company.create({ data: { id: otherCompanyId, name: 'Other Synthetic', edrpou: '99999998', customsToken: fakeToken } });
        await db.company.update({ where: { id: companyId }, data: { syncSettings: { autoSyncEnabled: false } } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        expect(await db.backgroundSyncState.count()).toBe(0);
        expect(await worker.getBackgroundSyncStatus(companyId)).toEqual({ enabled: false });

        await db.company.update({ where: { id: companyId }, data: { syncSettings: { autoSyncEnabled: true } } });
        await db.company.update({ where: { id: otherCompanyId }, data: { customsToken: '', syncSettings: { autoSyncEnabled: true } } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.recordBackgroundSyncPresence(otherCompanyId, fakeToken);
        expect(await db.backgroundSyncState.count()).toBe(1);
        gateway.list.mockResolvedValue({ ok: true, guids: [], counts: zeroCounts });
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06', []);

        await db.company.update({ where: { id: companyId }, data: { syncSettings: { autoSyncEnabled: false } } });
        vi.setSystemTime(new Date('2026-12-06T12:20:00Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        expect(await worker.getBackgroundSyncStatus(companyId)).toEqual({ enabled: false });
        expect(await db.backgroundSyncDay.count({ where: { companyId, verifiedAt: { not: null } } })).toBe(7);
    });

    it('does not retry denied credentials and never deletes a saved declaration beyond the import floor', async () => {
        await db.declaration.create({ data: { companyId, mrn: 'SYNTH-OLD', date: new Date('2016-02-01T12:00:00Z') } });
        gateway.list.mockResolvedValue({ ok: false, failure: { status: 403, code: 'ACCESS_DENIED' } });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        expect((await worker.getBackgroundSyncStatus(companyId)).status).toBe('blocked');
        expect(await db.declaration.count({ where: { companyId, mrn: 'SYNTH-OLD' } })).toBe(1);
    });

    it('account discovery plus exact online requests drain 11 queued synthetic details for two writable companies, with a single shared gate and current rights', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN','1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY','1');
        const userId='account-driver-fixture-user', viewer='account-driver-viewer-fixture', noToken='account-driver-no-token-fixture';
        await db.company.createMany({data:[
            {id:otherCompanyId,name:'Synthetic second company',edrpou:'90012100',customsToken:fakeToken},
            {id:viewer,name:'Synthetic viewer company',edrpou:'90012102',customsToken:fakeToken},
            {id:noToken,name:'Synthetic no token',edrpou:'90012103'},
        ]});
        await db.user.create({data:{id:userId,email:'account-driver-fixture@invalid.example',activeCompanyId:companyId}});
        try {
            await db.userCompany.createMany({data:[
                {userId,companyId,role:'OWNER'},
                {userId,companyId:otherCompanyId,role:'MEMBER'},
                {userId,companyId:viewer,role:'VIEWER'},
                {userId,companyId:noToken,role:'OWNER'},
            ]});
            gateway.auth.mockResolvedValue({user:{id:userId,email:'account-driver-fixture@invalid.example'}});
            const {GET:discover}=await import('@/app/api/background-sync/companies/route');
            const {POST,GET}=await import('@/app/api/background-sync/route');
            const discovery=await discover();expect(discovery.status).toBe(200);
            expect((await discovery.json()).companyIds.sort()).toEqual([companyId,otherCompanyId].sort());
            expect(gateway.detail).not.toHaveBeenCalled();
            for(const [id,count] of [[companyId,9],[otherCompanyId,2]] as const){
                await worker.recordBackgroundSyncPresence(id,fakeToken);
                await db.backgroundSyncState.update({where:{companyId:id},data:{nextListAt:new Date(Date.now()+15*60_000)}});
                await db.backgroundSyncDetail.createMany({data:Array.from({length:count},(_,i)=>({companyId:id,guid:id+'-detail-'+i,priorityDay:'2026-12-06',retryAt:new Date()}))});
            }
            gateway.detail.mockResolvedValue({ok:true,outcome:'stored'});
            const req=(id:string,method:string)=>new Request('https://mrnode.brokerua.com/api/background-sync?companyId='+id,{method,headers:{origin:'https://mrnode.brokerua.com','sec-fetch-site':'same-origin'}});
            const once=async(id:string)=>{
                const response=await POST(req(id,'POST'));expect(response.status).toBe(200);
                return response.json();
            };
            const first=await once(companyId);
            expect(first.pendingDetails).toBe(8);
            expect(Date.parse(first.globalNextRequestAt)).toBe(Date.now()+1000);
            await once(otherCompanyId); // not allowed before shared budget expires
            expect(gateway.detail).toHaveBeenCalledTimes(1);
            const sequence=[otherCompanyId,companyId,otherCompanyId,...Array(7).fill(companyId)];
            for(const id of sequence){
                vi.setSystemTime(new Date(Date.now()+1000));
                await once(id);
            }
            expect(gateway.detail.mock.calls.map(([id])=>id)).toEqual([companyId,...sequence]);
            expect(await db.backgroundSyncDetail.count({where:{companyId:{in:[companyId,otherCompanyId]}}})).toBe(0);
            expect(gateway.list).not.toHaveBeenCalled();
            expect(await db.user.findUniqueOrThrow({where:{id:userId},select:{activeCompanyId:true}})).toEqual({activeCompanyId:companyId});
            await db.userCompany.update({where:{userId_companyId:{userId,companyId:otherCompanyId}},data:{isActive:false}});
            expect(await (await discover()).json()).toMatchObject({companyIds:[companyId]});
            expect((await POST(req(otherCompanyId,'POST'))).status).toBe(403);
            expect((await GET(req(companyId,'GET'))).status).toBe(200);
            expect(gateway.detail).toHaveBeenCalledTimes(11);
        }finally{
            await db.userCompany.deleteMany({where:{userId}});
            await db.user.delete({where:{id:userId}});
            await db.company.deleteMany({where:{id:{in:[viewer,noToken]}}});
        }
    });

    it('online-only keeps queued work dormant across silence and checks only the exact company on return', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', '1');
        await db.company.create({data:{id:otherCompanyId, name:'Synthetic other', edrpou:'90012100', customsToken:fakeToken}});
        const old = new Date('2026-12-06T11:40:00Z');
        await worker.recordBackgroundSyncPresence(otherCompanyId,fakeToken,old);
        await worker.recordBackgroundSyncPresence(companyId,fakeToken,old);
        gateway.list.mockResolvedValue({ok:true,guids:[],counts:zeroCounts});
        const before = await db.backgroundSyncState.findUniqueOrThrow({where:{companyId}});
        await worker.runBackgroundSyncTick();
        worker.startBackgroundSyncWorker();
        expect(gateway.list).not.toHaveBeenCalled();
        expect(await db.backgroundSyncState.findUniqueOrThrow({where:{companyId}})).toEqual(before);
        await db.backgroundSyncState.update({where:{companyId},data:{nextRunAt:new Date('2026-12-06T18:00:00Z')}});
        await worker.recordBackgroundSyncPresence(companyId,fakeToken);
        const permit = {companyId, stillAuthorized: async()=>true};
        await worker.runBackgroundSyncTick(permit);
        expect(gateway.list).toHaveBeenCalledTimes(1);
        expect(gateway.list.mock.calls[0][0]).toBe(companyId);
        expect(await db.backgroundSyncActivity.count({where:{companyId}})).toBe(1);
        expect(await db.backgroundSyncActivity.count({where:{companyId:otherCompanyId}})).toBe(0);
        expect((await db.backgroundSyncState.findUniqueOrThrow({where:{companyId}})).nextListAt).toEqual(new Date('2026-12-06T12:15:00Z'));
        vi.setSystemTime(new Date('2026-12-06T12:01:00Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
    });

    it('online-only serializes two tabs and leaves the second company untouched even if due', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', '1');
        await db.company.create({data:{id:otherCompanyId, name:'Synthetic other', edrpou:'90012100', customsToken:fakeToken}});
        await worker.recordBackgroundSyncPresence(companyId,fakeToken);
        await worker.recordBackgroundSyncPresence(otherCompanyId,fakeToken);
        let release!: (value: unknown) => void;
        gateway.list.mockReturnValueOnce(new Promise(resolve => {release=resolve;}));
        const first=worker.runBackgroundSyncTick({companyId,stillAuthorized:async()=>true});
        await vi.waitFor(()=>expect(gateway.list).toHaveBeenCalledTimes(1));
        await Promise.all([worker.runBackgroundSyncTick({companyId,stillAuthorized:async()=>true}),
            worker.runBackgroundSyncTick({companyId:otherCompanyId,stillAuthorized:async()=>true})]);
        expect(gateway.list).toHaveBeenCalledTimes(1);
        release({ok:true,guids:[],counts:zeroCounts});
        await first;
        expect(await db.backgroundSyncActivity.count({where:{companyId:otherCompanyId}})).toBe(0);
    });

    it('online-only does not consume queue items when authorization ends before transport', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', '1');
        await worker.recordBackgroundSyncPresence(companyId,fakeToken);
        const permit = {companyId,stillAuthorized:vi.fn()
            .mockResolvedValueOnce(true).mockResolvedValueOnce(false)};
        await worker.runBackgroundSyncTick(permit);
        expect(gateway.list).not.toHaveBeenCalled();
        expect(gateway.detail).not.toHaveBeenCalled();
        expect((await db.backgroundSyncState.findUniqueOrThrow({where:{companyId}})).nextListAt).toBeNull();
        expect((await db.backgroundSyncGate.findUniqueOrThrow({where:{id:'customs'}})).leaseId).toBeNull();
    });

    it('real POST path resumes persisted details only for an active authorized owner', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ONLINE_ONLY', '1');
        const userId = 'synthetic-online-owner';
        await db.user.create({data:{id:userId,email:'online-owner@invalid.example'}});
        try {
            await db.userCompany.create({data:{userId,companyId,role:'OWNER'}});
            gateway.auth.mockResolvedValue({user:{id:userId,email:'online-owner@invalid.example'}});
            await storeGuids(['synthetic-online-guid']);
            gateway.list.mockResolvedValue({ok:true,guids:['synthetic-online-guid'],counts:zeroCounts});
            gateway.detail.mockResolvedValue({ok:true,outcome:'stored'});
            const {POST}=await import('@/app/api/background-sync/route');
            const request=()=>new Request('https://example.invalid/api/background-sync?companyId='+companyId,{
                method:'POST',headers:{origin:'https://example.invalid','sec-fetch-site':'same-origin'},
            });
            expect((await POST(request())).status).toBe(200);
            expect(gateway.list).toHaveBeenCalledTimes(1);
            expect(await db.backgroundSyncDetail.count({where:{companyId}})).toBe(1);
            vi.setSystemTime(new Date('2026-12-06T12:05:00Z'));
            await worker.runBackgroundSyncTick();
            expect(gateway.detail).not.toHaveBeenCalled();
            expect(await db.backgroundSyncDetail.count({where:{companyId}})).toBe(1);
            await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{isActive:false}});
            expect((await POST(request())).status).toBe(403);
            expect(gateway.detail).not.toHaveBeenCalled();
            await db.userCompany.update({where:{userId_companyId:{userId,companyId}},data:{isActive:true}});
            expect((await POST(request())).status).toBe(200);
            expect(gateway.detail).toHaveBeenCalledTimes(1);
            expect(gateway.detail.mock.calls[0].slice(0,2)).toEqual([companyId,'synthetic-online-guid']);
            expect(await db.backgroundSyncDetail.count({where:{companyId}})).toBe(0);
            expect(gateway.list).toHaveBeenCalledTimes(1);
        } finally {
            await db.userCompany.deleteMany({where:{userId}});
            await db.user.delete({where:{id:userId}});
        }
    });
});
