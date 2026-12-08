import 'server-only';
import { runInvitationMailProbe } from './invitation-email';

const TICK_MS = 60_000;
type Cadence = 1 | 2;

export function automaticMailProbeCadence(value: string | undefined): Cadence | null {
    return value === '1' ? 1 : value === '2' ? 2 : null;
}

export function automaticMailProbeSlot(now: Date, cadence: Cadence): string | null {
    const hour = now.getUTCHours();
    // Do not replay old checks after downtime or race the independent inbox check.
    if (!Number.isFinite(hour) || hour % cadence !== 0 || now.getUTCMinutes() >= 5) return null;
    return now.toISOString().slice(0, 13) + 'Z';
}

export function createInviteMailProbeTick(
    cadence: Cadence,
    send: typeof runInvitationMailProbe = runInvitationMailProbe,
) {
    let lastSlot: string | undefined;
    let inFlight = false;
    return async (now = new Date()) => {
        const slot = automaticMailProbeSlot(now, cadence);
        if (!slot || inFlight || (lastSlot !== undefined && slot <= lastSlot)) return null;
        lastSlot = slot;
        inFlight = true;
        try {
            // The stable provider idempotency key also covers restarts and replica overlaps.
            return await send(now, 'automatic');
        } finally {
            inFlight = false;
        }
    };
}

const runtime = globalThis as typeof globalThis & { mrnodeInviteMailProbeTimer?: ReturnType<typeof setInterval> };

export function startInviteMailProbeWorker() {
    const cadence = automaticMailProbeCadence(process.env.MRNODE_INVITE_MONITOR_AUTO_HOURS);
    if (cadence === null || runtime.mrnodeInviteMailProbeTimer) return;

    const tick = createInviteMailProbeTick(cadence);
    const run = () => {
        const now = new Date();
        void tick(now).then(result => {
            if (!result) return;
            // Only the slot and coarse result are logged; no credentials or personal data.
            console.info('[invite-mail-auto]', {
                slot: automaticMailProbeSlot(now, cadence),
                outcome: result.accepted ? 'accepted' : result.kind,
            });
        }).catch(() => console.warn('[invite-mail-auto] check unavailable'));
    };
    runtime.mrnodeInviteMailProbeTimer = setInterval(run, TICK_MS);
    runtime.mrnodeInviteMailProbeTimer.unref?.();
    run();
}
