import { describe, expect, it } from 'vitest';
import { inviteMailBannerNotice } from '@/lib/invitation-mail-banner';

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
