const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export type MailCadence = 1 | 2;
export type ActiveProbe = {
    subject: string | null;
    probeStartedAt: Date | null;
    probeAcceptedAt: Date | null;
    observedAt: Date;
    status: string;
};
export type ProbeSubmission = { accepted: true; subject: string } |
    { accepted?: false; kind: 'unavailable' | 'provider-failure' };
export type ProbeObservation = { mailbox: 'inbox' | 'spam'; receivedAt: Date } |
    { mailbox: 'missing' | 'unavailable'; receivedAt?: never };

export function activeMailProbeSlot(now: Date, cadence: MailCadence) {
    return new Date(Math.floor(now.getTime() / (cadence * HOUR)) * cadence * HOUR);
}
export function activeMailMonitorEnabled() {
    return process.env.MRNODE_INVITE_MONITOR_ACTIVE_ONLY === '1';
}
export function automaticProbeSubject(slot: Date) {
    return '[MRNode automatic delivery check] ' + slot.toISOString().slice(0,13) + 'Z';
}
// Legacy observer records the UTC bucket but not acceptance/subject. Do not
// resubmit that bucket when switching to active-only; the provider may already
// have accepted the same idempotency key before our new claim timestamp.
export function isLegacyProbeForSlot(row: Pick<ActiveProbe,'subject'|'probeStartedAt'|'probeAcceptedAt'> | null, subject: string) {
    if (!row || row.subject || row.probeAcceptedAt || !row.probeStartedAt) return false;
    const match=subject.match(/^\[MRNode automatic delivery check\] (\d{4}-\d{2}-\d{2}T\d{2}Z)$/);
    if(!match)return false;
    const slot=new Date(match[1].slice(0,-1)+':00:00.000Z');
    return Number.isFinite(slot.getTime())&&row.probeStartedAt.getTime()===slot.getTime();
}
export function createActiveMailTick(cadence: MailCadence, deps: {
    read: () => Promise<ActiveProbe | null>;
    ready: (signal?: AbortSignal) => Promise<boolean>;
    claim: (subject: string, now: Date) => Promise<boolean>;
    send: (slot: Date, kind: 'automatic') => Promise<ProbeSubmission>;
    finish: (subject: string, started: Date, result: ProbeSubmission) => Promise<unknown>;
    observe: (probe: ActiveProbe) => Promise<ProbeObservation>;
    save: (probe: ActiveProbe, observation: ProbeObservation) => Promise<unknown>;
}) {
    let inFlight = false;
    return async (now: Date, stillAuthorized: () => Promise<boolean>, signal?: AbortSignal) => {
        if (inFlight || signal?.aborted || !await stillAuthorized() || signal?.aborted || inFlight) return;
        inFlight = true;
        try {
            const slot = activeMailProbeSlot(now, cadence);
            const subject = automaticProbeSubject(slot);
            const row = await deps.read();
            const eligibleObservation = row?.probeAcceptedAt && row.probeStartedAt && row.subject &&
                /^\[MRNode automatic delivery check\] \d{4}-\d{2}-\d{2}T\d{2}Z$/.test(row.subject) &&
                ['waiting', 'check-unavailable', 'not-delivered', 'spam'].includes(row.status);
            if (eligibleObservation && row.probeAcceptedAt && now.getTime()-row.probeAcceptedAt.getTime() < 2 * HOUR) {
                const wait = row.status === 'not-delivered' || row.status === 'spam' ? 15 * MINUTE : 5 * MINUTE;
                if (now.getTime()-row.probeAcceptedAt.getTime() >= 10 * MINUTE &&
                    now.getTime()-row.observedAt.getTime() >= wait &&
                    !signal?.aborted && await stillAuthorized() && !signal?.aborted) {
                    const result = await deps.observe(row);
                    await deps.save(row,result);
                }
                return;
            }
            if (row?.subject === subject || isLegacyProbeForSlot(row, subject) || signal?.aborted || !await stillAuthorized() || signal?.aborted) return;
            // A syntactically valid URL is not proof the owner endpoint is live.
            // Readiness is a bound, authenticated metadata-only check, not a Gmail message query.
            if (!await deps.ready(signal) || signal?.aborted || !await stillAuthorized() || signal?.aborted) return;
            if (!await deps.claim(subject, now)) return;
            if (signal?.aborted || !await stillAuthorized() || signal?.aborted) {
                await deps.finish(subject, now, {kind: 'unavailable'});
                return;
            }
            const result = await deps.send(slot, 'automatic');
            // Once the provider is called, the result must be recorded even if the tab closes.
            await deps.finish(subject, now, result);
        } finally { inFlight = false; }
    };
}
