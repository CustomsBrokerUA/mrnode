// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runInvitationMailProbe } from '../invitation-email';
import { automaticMailProbeCadence, automaticMailProbeSlot, createInviteMailProbeTick } from '../invite-mail-probe-worker';

beforeEach(() => {
    vi.stubEnv('MRNODE_INVITE_MAIL_KEY', 'test-only');
    vi.stubEnv('MRNODE_INVITE_MAIL_FROM', 'codes@example.invalid');
    vi.stubEnv('MRNODE_INVITE_MONITOR_TO', 'monitor@example.invalid');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('defaults off and checks only current UTC slots at the agreed cadence', () => {
    expect(automaticMailProbeCadence(undefined)).toBeNull();
    expect(automaticMailProbeCadence('0')).toBeNull();
    expect(automaticMailProbeCadence('1')).toBe(1);
    expect(automaticMailProbeCadence('2')).toBe(2);
    expect(automaticMailProbeSlot(new Date('2026-12-08T10:04:59Z'), 2)).toBe('2026-12-08T10Z');
    expect(automaticMailProbeSlot(new Date('2026-12-08T10:05:00Z'), 2)).toBeNull();
    expect(automaticMailProbeSlot(new Date('2026-12-08T11:00:00Z'), 2)).toBeNull();
    expect(automaticMailProbeSlot(new Date('2026-12-08T11:00:00Z'), 1)).toBe('2026-12-08T11Z');
});

it('sends only one canary in a slot and keeps the same deduplication key across restarts', async () => {
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const tick = createInviteMailProbeTick(2);
    const at = new Date('2026-12-08T10:01:00Z');
    const [first, overlapping] = await Promise.all([tick(at), tick(at)]);
    expect(first).toEqual({ accepted: true, subject: '[MRNode automatic delivery check] 2026-12-08T10Z' });
    expect(overlapping).toBeNull();
    expect(await tick(new Date('2026-12-08T10:04:00Z'))).toBeNull();
    await createInviteMailProbeTick(2)(new Date('2026-12-08T10:03:00Z'));
    await runInvitationMailProbe(at);
    expect(fetch.mock.calls).toHaveLength(3);
    const keys = fetch.mock.calls.map(([, o]) => new Headers(o.headers).get('Idempotency-Key'));
    expect(keys).toEqual(['mrnode-invite-probe/auto/2026-12-08T10', 'mrnode-invite-probe/auto/2026-12-08T10', 'mrnode-invite-probe/2026-12-08T10']);
    const payload = JSON.parse(String(fetch.mock.calls[0][1].body));
    expect(payload.to).toEqual(['monitor@example.invalid']);
    expect(payload.text).toContain('Це не код входу.');
});

it('does not send if the recipient is not configured', async () => {
    vi.stubEnv('MRNODE_INVITE_MONITOR_TO', '');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(await createInviteMailProbeTick(2)(new Date('2026-12-08T10:00:00Z')))
        .toMatchObject({ kind: 'unavailable' });
    expect(fetch).not.toHaveBeenCalled();
});
