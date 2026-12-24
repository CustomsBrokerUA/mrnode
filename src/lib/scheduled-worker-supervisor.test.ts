// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { createScheduledWorkerSupervisor } from './scheduled-worker-supervisor';

function latch() {
    let release!: () => void;
    return { promise: new Promise<void>(resolve => { release = resolve; }), release: () => release() };
}

describe('scheduled worker shutdown', () => {
    it('waits for started work, does not admit another tick, and refuses a new worker', async () => {
        const supervisor = createScheduledWorkerSupervisor();
        const started = latch(), finish = latch();
        const work = vi.fn(async () => { started.release(); await finish.promise; });
        expect(supervisor.start('customs-sync', 1, work, vi.fn())).toBe(true);
        expect(supervisor.start('customs-sync', 1, work, vi.fn())).toBe(false);
        await started.promise;
        const drain = supervisor.drain(1000);
        expect(supervisor.start('invite-mail', 1, work, vi.fn())).toBe(false);
        finish.release();
        await expect(drain).resolves.toBe('idle');
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('fails closed on deadline, but can confirm idle after the same work completes', async () => {
        const supervisor = createScheduledWorkerSupervisor();
        const finish = latch();
        const work = vi.fn(() => finish.promise);
        supervisor.start('declaration-restore', 1, work, vi.fn());
        await expect(supervisor.drain(5)).resolves.toBe('timed-out');
        expect(supervisor.start('historical-alias', 1, work, vi.fn())).toBe(false);
        finish.release();
        await expect(supervisor.drain(1000)).resolves.toBe('idle');
        expect(work).toHaveBeenCalledTimes(1);
    });

    it('releases an errored tick without exposing its error to the caller', async () => {
        const supervisor = createScheduledWorkerSupervisor();
        const logger = vi.fn();
        supervisor.start('invite-mail', 100, async () => { throw new Error('fixture failure'); }, logger);
        await expect(supervisor.drain(1000)).resolves.toBe('idle');
        expect(logger).toHaveBeenCalledExactlyOnceWith();
    });
});
