// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

describe.runIf(enabled)('background worker on isolated PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('../db'));
        worker = await import('../background-sync-worker');
    });
    beforeEach(async () => {
        vi.useRealTimers();
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.resetAllMocks();
        await db.backgroundSyncGate.deleteMany({ where: { id: 'customs' } });
        await db.declaration.deleteMany({ where: { companyId } });
        await db.company.deleteMany({ where: { id: companyId } });
        await db.company.create({ data: { id: companyId, name: 'Synthetic', edrpou: '99999999', customsToken: 'test-only-encrypted-token-placeholder' } });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
    });

    afterAll(async () => {
        vi.useRealTimers();
        await db.$disconnect();
    });

    it('deduplicates browser presence, persists the first week and resumes missing details after an expired lease', async () => {
        gateway.list.mockResolvedValue({ ok: true, guids: ['SYNTH-GUID', 'SYNTH-GUID'] });
        gateway.detail.mockResolvedValue({ ok: true, outcome: 'stored' });
        await Promise.all([
            worker.recordBackgroundSyncPresence(companyId, 'test-only-encrypted-token-placeholder'),
            worker.recordBackgroundSyncPresence(companyId, 'test-only-encrypted-token-placeholder'),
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
        await worker.recordBackgroundSyncPresence(companyId, 'test-only-encrypted-token-placeholder');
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
        await worker.recordBackgroundSyncPresence(companyId, 'test-only-encrypted-token-placeholder');
        await worker.runBackgroundSyncTick();
        vi.setSystemTime(new Date('2027-01-01T12:00:00Z'));
        await worker.recordBackgroundSyncPresence(companyId, 'test-only-encrypted-token-placeholder');
        await worker.runBackgroundSyncTick();
        expect(gateway.list).toHaveBeenCalledTimes(1);
        expect((await worker.getBackgroundSyncStatus(companyId)).status).toBe('blocked');
        expect(await db.declaration.count({ where: { companyId, mrn: 'SYNTH-OLD' } })).toBe(1);
    });
});
