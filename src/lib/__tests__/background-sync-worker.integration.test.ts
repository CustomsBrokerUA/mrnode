// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

let db: typeof import('../db').db;
let worker: typeof import('../background-sync-worker');

const gateway = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn() }));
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

describe.runIf(enabled)('background worker on isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('../db'));
        worker = await import('../background-sync-worker');
    });
    beforeEach(async () => {
        vi.useRealTimers();
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', companyId);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', undefined);
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', undefined);
        vi.resetAllMocks();
        await db.backgroundSyncGate.deleteMany({ where: { id: 'customs' } });
        await db.declaration.deleteMany({ where: { companyId } });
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
        gateway.list.mockResolvedValue({ ok: true, guids: [] });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06');
        expect(await db.backgroundSyncState.findUnique({ where: { companyId: otherCompanyId } })).toEqual(otherBefore);
        expect(await worker.getBackgroundSyncStatus(otherCompanyId)).toEqual({ enabled: false });
        expect(await db.backgroundSyncDay.count({ where: { companyId: otherCompanyId } })).toBe(0);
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
        gateway.list.mockResolvedValue({ ok: true, guids: ['SYNTH-GUID', 'SYNTH-GUID'] });
        gateway.detail.mockResolvedValue({ ok: true, outcome: 'stored' });
        await Promise.all([
            worker.recordBackgroundSyncPresence(companyId, fakeToken),
            worker.recordBackgroundSyncPresence(companyId, fakeToken),
        ]);
        expect(gateway.list).not.toHaveBeenCalled();
        await Promise.all([worker.runBackgroundSyncTick(), worker.runBackgroundSyncTick()]);
        expect(gateway.list).toHaveBeenCalledExactlyOnceWith(companyId, '2026-11-30', '2026-12-06');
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
        expect((await worker.getBackgroundSyncStatus(companyId)).lastCompletedAt).not.toBeNull();
    });

    it('uses persisted backoff after throttling, then checkpoints an empty successful range', async () => {
        gateway.list.mockResolvedValueOnce({ ok: false, failure: { status: 429, code: 'RATE_LIMIT', retryAfter: 1200 } })
            .mockResolvedValueOnce({ ok: true, guids: [] });
        await worker.recordBackgroundSyncPresence(companyId, fakeToken);
        await worker.runBackgroundSyncTick();
        expect(await db.backgroundSyncDay.count({ where: { companyId, verifiedAt: { not: null } } })).toBe(0);
        expect((await db.backgroundSyncGate.findUnique({ where: { id: 'customs' } }))?.nextRequestAt?.toISOString()).toBe('2026-12-06T12:20:00.000Z');
        vi.setSystemTime(new Date('2026-12-06T12:19:59Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        vi.setSystemTime(new Date('2026-12-06T12:20:01Z'));
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(2);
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
});
