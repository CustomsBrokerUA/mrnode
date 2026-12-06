// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    findFirst: vi.fn(), updateMany: vi.fn(), execute: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({
    db: { declarationRestoreJob: { findFirst: mocks.findFirst, updateMany: mocks.updateMany } },
}));

import { runDeclarationRestoreTick, startDeclarationRestoreWorker } from '../declaration-restore-worker';

type Job = {
    id: string;
    companyId: string;
    deletionId: string;
    requestedBy: string;
    status: string;
    notBefore: Date;
    createdAt: Date;
    attempts: number;
    leaseId: string | null;
    leaseUntil: Date | null;
    lastError: string | null;
    finishedAt: Date | null;
};

type ConditionValue = string | null | { lte?: Date; gt?: Date };
type Condition = { OR?: Condition[] } & Partial<Record<Exclude<keyof Job, 'attempts'>, ConditionValue>>;

const now = new Date('2026-12-06T12:00:00Z');
const later = new Date('2026-12-06T12:20:00Z');
const example: Job = {
    id: 'restore-1', companyId: 'tenant-1', deletionId: 'marker-1', requestedBy: 'member-1',
    status: 'queued', attempts: 0, notBefore: now, leaseId: null, leaseUntil: null,
    lastError: null, finishedAt: null, createdAt: now,
};
let jobs: Job[];

function matches(job: Job, where: Condition): boolean {
    if (where.OR && !where.OR.some((option) => matches(job, option))) return false;
    return Object.entries(where).filter(([field]) => field !== 'OR').every(([field, value]) => {
        const actual = job[field as keyof Job];
        if (value && typeof value === 'object') {
            const filter = value as Exclude<ConditionValue, string | null>;
            return actual instanceof Date &&
                (!filter.lte || actual.getTime() <= filter.lte.getTime()) &&
                (!filter.gt || actual.getTime() > filter.gt.getTime());
        }
        return actual === value;
    });
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    vi.resetAllMocks();
    jobs = [{ ...example }];
    mocks.findFirst.mockImplementation(async ({ where }) => {
        const row = jobs.find((item) => matches(item, where));
        return row ? { ...row } : null;
    });
    mocks.updateMany.mockImplementation(async ({ where, data }) => {
        const targets = jobs.filter((item) => matches(item, where));
        targets.forEach((item) => Object.assign(item, data));
        return { count: targets.length };
    });
});

afterEach(() => vi.useRealTimers());

describe('durable declaration restore consumer', () => {
    it('claims one exact request under concurrent ticks and passes only its persisted scope', async () => {
        jobs.push({ ...example, id: 'future', companyId: 'tenant-2', notBefore: later });
        mocks.execute.mockResolvedValue({ outcome: 'restored' });

        await Promise.all([runDeclarationRestoreTick(mocks.execute), runDeclarationRestoreTick(mocks.execute)]);

        expect(mocks.execute).toHaveBeenCalledExactlyOnceWith({
            id: 'restore-1', companyId: 'tenant-1', deletionId: 'marker-1', requestedBy: 'member-1',
            leaseId: expect.any(String),
        });
        expect(jobs[0]).toMatchObject({ status: 'restored', leaseId: null, leaseUntil: null, finishedAt: now });
        expect(jobs[1]).toMatchObject({ status: 'queued', attempts: 0, leaseId: null });
    });

    it('does not reclaim a live lease; a later worker resumes an expired job with a new lease', async () => {
        Object.assign(jobs[0]!, { status: 'running', leaseId: 'lost-lease', leaseUntil: later, attempts: 1 });
        mocks.execute.mockResolvedValue({ outcome: 'restored' });
        await runDeclarationRestoreTick(mocks.execute);
        expect(mocks.execute).not.toHaveBeenCalled();

        vi.setSystemTime(later);
        await runDeclarationRestoreTick(mocks.execute);
        expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            id: 'restore-1', leaseId: expect.not.stringMatching(/^lost-lease$/),
        }));
        expect(jobs[0]).toMatchObject({ status: 'restored', attempts: 1, finishedAt: later });
    });

    it('waits for the provider scheduling gate without spending an attempt or spinning', async () => {
        Object.assign(jobs[0]!, { attempts: 1, lastError: 'Тимчасова помилка' });
        mocks.execute.mockResolvedValue({ outcome: 'defer', message: 'Зайнято', retryAt: later });
        await runDeclarationRestoreTick(mocks.execute);
        expect(jobs[0]).toMatchObject({
            status: 'queued', attempts: 1, notBefore: later, leaseId: null, lastError: 'Тимчасова помилка',
        });
        vi.setSystemTime(new Date(later.getTime() - 1));
        await runDeclarationRestoreTick(mocks.execute);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
    });

    it('persists each retry time and stops after the fourth temporary failure', async () => {
        for (let attempt = 1; attempt <= 4; attempt++) {
            const dueAt = new Date(now.getTime() + attempt * 1_200_000);
            mocks.execute.mockResolvedValueOnce({ outcome: 'retry', message: 'Тимчасова\nпомилка', retryAt: dueAt });
            await runDeclarationRestoreTick(mocks.execute);
            expect(jobs[0]).toMatchObject({ attempts: attempt, leaseId: null, lastError: 'Тимчасова помилка' });
            if (attempt < 4) {
                expect(jobs[0]).toMatchObject({ status: 'queued', notBefore: dueAt, finishedAt: null });
                vi.setSystemTime(new Date(dueAt.getTime() - 1));
                await runDeclarationRestoreTick(mocks.execute);
                expect(mocks.execute).toHaveBeenCalledTimes(attempt);
            }
            vi.setSystemTime(dueAt);
        }
        expect(jobs[0]).toMatchObject({ status: 'failed', attempts: 4, finishedAt: new Date(now.getTime() + 3_600_000) });
        await runDeclarationRestoreTick(mocks.execute);
        expect(mocks.execute).toHaveBeenCalledTimes(4);
    });

    it('does not overwrite an atomically saved receipt or a replacement lease', async () => {
        mocks.execute.mockImplementationOnce(async () => {
            Object.assign(jobs[0]!, { status: 'restored', finishedAt: later, leaseId: null, leaseUntil: null });
            return { outcome: 'restored' };
        });
        await runDeclarationRestoreTick(mocks.execute);
        expect(jobs[0]).toMatchObject({ status: 'restored', finishedAt: later });

        jobs = [{ ...example }];
        mocks.execute.mockImplementationOnce(async () => {
            Object.assign(jobs[0]!, { status: 'running', leaseId: 'replacement', leaseUntil: later });
            return { outcome: 'failed', message: 'Result from replaced lease' };
        });
        await runDeclarationRestoreTick(mocks.execute);
        expect(jobs[0]).toMatchObject({ status: 'running', leaseId: 'replacement', lastError: null });
    });

    it('retries unexpected operation failures without exposing exception details', async () => {
        mocks.execute.mockRejectedValue(new Error('synthetic private server exception'));
        await runDeclarationRestoreTick(mocks.execute);
        expect(jobs[0]).toMatchObject({
            status: 'queued', attempts: 1, notBefore: new Date(now.getTime() + 60_000),
            lastError: 'Тимчасова помилка під час відновлення.',
        });
    });

    it('cannot allow a past or invalid defer schedule to immediately hit the provider again', async () => {
        mocks.execute.mockResolvedValue({ outcome: 'defer', message: 'Зайнято', retryAt: new Date(0) });
        await runDeclarationRestoreTick(mocks.execute);
        expect(jobs[0]).toMatchObject({ status: 'queued', attempts: 0, notBefore: new Date(now.getTime() + 5_000) });
        await runDeclarationRestoreTick(mocks.execute);
        expect(mocks.execute).toHaveBeenCalledTimes(1);
    });

    it('does not start a timer or read the database as an instrumentation side effect in tests', () => {
        startDeclarationRestoreWorker();
        expect(mocks.findFirst).not.toHaveBeenCalled();
    });
});
