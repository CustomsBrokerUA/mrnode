import 'server-only';
import { scheduledWorkerSupervisor } from './scheduled-worker-supervisor';
import { runInvitationMailProbe } from './invitation-email';
import { automaticMailProbeCadence } from './invite-mail-observer';

const TICK_MS = 60_000;
type Cadence = 1 | 2;

export { automaticMailProbeCadence } from './invite-mail-observer';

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

export function startInviteMailProbeWorker() {
    const cadence = automaticMailProbeCadence(process.env.MRNODE_INVITE_MONITOR_AUTO_HOURS);
    if (cadence === null) return;
    const tick = createInviteMailProbeTick(cadence);
    scheduledWorkerSupervisor.start('invite-mail', TICK_MS, async () => {
        const now = new Date();
        const result = await tick(now);
        if (!result) return;
        // Only the slot and coarse result are logged; no credentials or personal data.
        console.info('[invite-mail-auto]', {
            slot: automaticMailProbeSlot(now, cadence),
            outcome: result.accepted ? 'accepted' : result.kind,
        });
    }, () => console.warn('[invite-mail-auto] check unavailable'));
}
