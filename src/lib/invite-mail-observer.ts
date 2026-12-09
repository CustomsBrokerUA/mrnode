import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

export const AUTO_MAIL_HEALTH_KEY = 'invite-mail-automatic';
const HOUR = 3_600_000;
export function automaticMailProbeCadence(value: string | undefined): 1 | 2 | null {
    return value === '1' ? 1 : value === '2' ? 2 : null;
}

const payload = z.object({
    slot: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}Z$/),
    mailbox: z.enum(['inbox', 'spam', 'missing', 'unavailable']),
    receivedAt: z.string().datetime().optional(),
}).strict();

export function observerAuthorized(header: string | null, key: string | undefined) {
    if (!key || !/^[a-f0-9]{64}$/.test(key)) return false;
    if (!header || !/^Bearer [a-f0-9]{64}$/.test(header)) return false;
    return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(key));
}

export function parseObserverResult(input: unknown, now: Date, cadence: 1 | 2) {
    const parsed = payload.safeParse(input);
    if (!parsed.success) return null;
    const { slot, mailbox, receivedAt } = parsed.data;
    const started = new Date(slot.slice(0, -1) + ':00:00.000Z');
    const time = started.getTime();
    if (!Number.isFinite(time) || started.toISOString().slice(0, 13) + 'Z' !== slot ||
        started.getUTCHours() % cadence || now.getTime() - time < 16 * 60_000 ||
        now.getTime() - time >= cadence * HOUR) return null;
    const found = mailbox === 'inbox' || mailbox === 'spam';
    const received = receivedAt ? new Date(receivedAt) : null;
    if (found !== Boolean(received) || (received && (!Number.isFinite(received.getTime()) ||
        received < started || received > now))) return null;
    return { started, mailbox, received };
}

export type ObserverResult = NonNullable<ReturnType<typeof parseObserverResult>>;

export function observerStatus(mailbox: ObserverResult['mailbox']) {
    return { inbox: 'delivered', spam: 'spam', missing: 'not-delivered', unavailable: 'check-unavailable' }[mailbox];
}
