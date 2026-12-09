// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { decideInviteMailHealth as check } from '../../../scripts/lib/invite-mail-health.mjs';

const begin = '2026-12-07T15:00:00.000Z';
function sample(minute: number, mailbox: string, receivedAt?: string) {
    return {
        submission: 'accepted', acceptedAt: begin, mailbox, receivedAt,
        observedAt: `2026-12-07T15:${String(minute).padStart(2, '0')}:00.000Z`,
    };
}

describe('invitation delivery alerts', () => {
    it('never equates accepted with delivered and alerts at ten minutes', () => {
        const pending = check(sample(9, 'missing'));
        expect(pending.notify).toBeNull();
        expect(pending.state.status).toBe('waiting');
        const result = check(sample(10, 'missing'), pending.state);
        expect(result.notify).toEqual({ type: 'incident', reason: 'not-delivered' });
    });

    it('alerts immediately when the mail provider rejects the request', () => {
        const result = check({ observedAt: begin, submission: 'rejected' });
        expect(result.notify).toEqual({ type: 'incident', reason: 'provider-rejected' });
    });

    it('distinguishes a mailbox or monitor error from a real delivery failure', () => {
        const result = check(sample(10, 'unavailable'));
        expect(result.notify?.reason).toBe('check-unavailable');
        const later = check(sample(12, 'missing'), result.state);
        expect(later.notify?.reason).toBe('not-delivered');
    });

    it('reports spam distinctly, not as successful inbox delivery', () => {
        const result = check(sample(2, 'spam', '2026-12-07T15:01:00Z'));
        expect(result.notify?.reason).toBe('spam');
    });

    it('ignores stale checks and suppresses repeated alerts; sends one recovery', () => {
        const down = check(sample(10, 'missing'));
        const duplicate = check(sample(11, 'missing'), down.state);
        expect(duplicate.notify).toBeNull();
        const recovered = check(sample(15, 'inbox', '2026-12-07T15:14:00Z'), duplicate.state);
        expect(recovered.notify?.type).toBe('recovery');
        expect(check(sample(12, 'missing'), recovered.state).notify).toBeNull();
        expect(check(sample(16, 'inbox', '2026-12-07T15:14:00Z'), recovered.state).notify).toBeNull();
    });

    it('does not let an old receipt clear the current probe', () => {
        expect(() => check(sample(12, 'inbox', '2026-12-07T14:59:59.000Z'))).toThrow();
    });
    it('allows a fast receipt that arrived before the submit response finished', () => {
        const result = check({
            ...sample(2, 'inbox', '2026-12-07T14:59:59.500Z'),
            startedAt: '2026-12-07T14:59:59.000Z',
        });
        expect(result.state.status).toBe('delivered');
        expect(result.notify).toBeNull();
    });
});
