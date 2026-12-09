import { describe, expect, it } from 'vitest';
import { combinedMailBannerNotice, inviteMailBannerNotice } from '@/lib/invitation-mail-banner';

const now = new Date('2026-12-07T16:00:00Z');
const health = {
    observedAt: now, lastDeliveredAt: new Date('2026-12-07T15:30:00Z'),
    status: 'delivered', incident: null,
};
describe('administrator delivery banner', () => {
    it('shows an actual incident in red, including while a retry is waiting', () => {
        const result = inviteMailBannerNotice({ ...health, status: 'waiting', incident: 'provider-rejected' }, now);
        expect(result?.level).toBe('alert');
        expect(result?.text).toContain('Resend');
    });
    it('distinguishes an unavailable check from a delivery failure', () => {
        expect(inviteMailBannerNotice({ ...health, incident: 'check-unavailable' }, now)?.level).toBe('warning');
    });
    it('never shows a healthy banner before the first confirmed delivery or after the check goes stale', () => {
        expect(inviteMailBannerNotice(null, now)?.level).toBe('warning');
        expect(inviteMailBannerNotice(health, new Date('2026-12-07T19:00:00Z'))?.level).toBe('warning');
    });
    it('removes a banner when there is recent confirmed delivery and no active incident', () => {
        expect(inviteMailBannerNotice(health, now)).toBeNull();
    });
});

describe('automatic observer confirmation window', () => {
    const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    it('does not show a stale warning during a normal recheck window', () => {
        expect(combinedMailBannerNotice(null, health, true, at(135))).toBeNull();
        expect(combinedMailBannerNotice(null, health, true, at(145))).toBeNull();
        expect(combinedMailBannerNotice(null, health, true, at(146))?.level).toBe('warning');
    });
    it('keeps a confirmed failure red while waiting for the next confirmation', () => {
        const failure = { ...health, status: 'not-delivered', incident: 'not-delivered' };
        expect(combinedMailBannerNotice(null, failure, true, at(135))?.level).toBe('alert');
        expect(combinedMailBannerNotice(null, failure, true, at(146))?.level).toBe('warning');
    });
    it('preserves the manual freshness rule and warning for an unavailable Gmail check', () => {
        expect(combinedMailBannerNotice({ ...health, lastDeliveredAt: now }, null, false, at(131))?.level).toBe('warning');
        const failedCheck = { ...health, status: 'check-unavailable', incident: 'check-unavailable' };
        expect(combinedMailBannerNotice(null, failedCheck, true, at(135))?.text).toContain('Не вдалося перевірити доставку');
    });
});
