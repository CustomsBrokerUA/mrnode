// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://localhost:1/disabled');
const enabled = process.env.MRNODE_RESTORE_WORKER_TEST_DB === '1'
    && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    && url.pathname === '/mrnode_restore_worker_test';
const companyId = 'synthetic-restore-queue-company';
const otherCompanyId = 'synthetic-restore-queue-other-company';
const ids = [companyId, otherCompanyId];
const now = new Date('2026-12-06T12:00:00Z');
const next = new Date('2026-12-06T12:20:00Z');

let db: typeof import('../db').db;
let run: typeof import('../declaration-restore-worker').runDeclarationRestoreTick;

describe.runIf(enabled)('restore queue on isolated loopback PostgreSQL', () => {
    beforeAll(async () => {
        ({ db } = await import('../db'));
        ({ runDeclarationRestoreTick: run } = await import('../declaration-restore-worker'));
    });
    beforeEach(async () => {
        vi.useRealTimers();
        await db.company.deleteMany({ where: { id: { in: ids } } });
        await db.company.createMany({ data: [
            { id: companyId, name: 'Synthetic Tenant One', edrpou: '91827364' },
            { id: otherCompanyId, name: 'Synthetic Tenant Two', edrpou: '91827365' },
        ] });
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(now);
    });
    afterAll(async () => {
        vi.useRealTimers();
        await db.company.deleteMany({ where: { id: { in: ids } } });
        await db.$disconnect();
    });

    it('permits one claimant and does not consume another tenant job that is not due', async () => {
        const job = await db.declarationRestoreJob.create({ data: {
            companyId, deletionId: 'synthetic-due-marker', requestedBy: 'synthetic-first-member', notBefore: now,
        } });
        const untouched = await db.declarationRestoreJob.create({ data: {
            companyId: otherCompanyId, deletionId: 'synthetic-future-marker', requestedBy: 'synthetic-other-member', notBefore: next,
        } });
        const execute = vi.fn().mockResolvedValue({ outcome: 'restored' });
        await Promise.all([run(execute), run(execute), run(execute)]);

        expect(execute).toHaveBeenCalledExactlyOnceWith({
            id: job.id, companyId, deletionId: job.deletionId, requestedBy: job.requestedBy, leaseId: expect.any(String),
        });
        expect(await db.declarationRestoreJob.findUnique({ where: { id: job.id } })).toMatchObject({
            companyId, status: 'restored', leaseId: null, finishedAt: now,
        });
        expect(await db.declarationRestoreJob.findUnique({ where: { id: untouched.id } })).toEqual(untouched);
    });

    it('reclaims an expired lease and rejects a stale completion after another lease takes over', async () => {
        const job = await db.declarationRestoreJob.create({ data: {
            companyId, deletionId: 'synthetic-expired-marker', requestedBy: 'synthetic-first-member', notBefore: now,
            status: 'running', attempts: 1, leaseId: 'expired-lease', leaseUntil: now,
        } });
        const execute = vi.fn().mockImplementation(async () => {
            await db.declarationRestoreJob.update({
                where: { id: job.id },
                data: { leaseId: 'synthetic-replacement', leaseUntil: next },
            });
            return { outcome: 'retry', message: 'Synthetic stale result', retryAt: next };
        });
        await run(execute);
        expect(execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            id: job.id, leaseId: expect.not.stringMatching(/^expired-lease$/),
        }));
        expect(await db.declarationRestoreJob.findUnique({ where: { id: job.id } })).toMatchObject({
            status: 'running', leaseId: 'synthetic-replacement', leaseUntil: next, lastError: null, attempts: 1,
        });
    });
});
