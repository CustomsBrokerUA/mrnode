type Timer = ReturnType<typeof setInterval>;
type Entry = { timer?: Timer; inFlight?: Promise<void> };
type Name = 'customs-sync' | 'declaration-restore' | 'invite-mail' | 'historical-alias';
type Tick = () => Promise<unknown>;

export function createScheduledWorkerSupervisor() {
    const entries = new Map<Name, Entry>();
    let draining = false;

    function start(name: Name, interval: number, tick: Tick, onError: () => void) {
        if (draining || entries.has(name)) return false;
        const entry: Entry = {};
        entries.set(name, entry);
        const run = () => {
            if (draining || entry.inFlight) return;
            entry.inFlight = Promise.resolve().then(tick).then(() => undefined, () => {
                // Error text is produced by the existing worker-specific safe logger.
                try { onError(); } catch { /* Never let logging invalidate drain state. */ }
            }).finally(() => { entry.inFlight = undefined; });
        };
        entry.timer = setInterval(run, interval);
        entry.timer.unref?.();
        run();
        return true;
    }

    /** Terminal for this instance. Not an HTTP or fleet-wide write barrier. */
    async function drain(deadlineMs: number): Promise<'idle' | 'timed-out'> {
        if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 120_000) {
            throw new Error('Invalid scheduled worker drain deadline');
        }
        draining = true;
        const pending = [...entries.values()].flatMap(entry => {
            clearInterval(entry.timer);
            return entry.inFlight ? [entry.inFlight] : [];
        });
        if (!pending.length) return 'idle';
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                Promise.all(pending).then(() => 'idle' as const),
                new Promise<'timed-out'>(resolve => { timeout = setTimeout(() => resolve('timed-out'), deadlineMs); }),
            ]);
        } finally {
            clearTimeout(timeout);
        }
    }
    return { start, drain };
}

const state = globalThis as typeof globalThis & {
    mrnodeScheduledWorkerSupervisor?: ReturnType<typeof createScheduledWorkerSupervisor>;
};
export const scheduledWorkerSupervisor = state.mrnodeScheduledWorkerSupervisor ??= createScheduledWorkerSupervisor();
