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

describe('Free hosting / latest delivery evidence', () => {
    const missing = { ...health, status: 'not-delivered', incident: 'not-delivered', lastDeliveredAt: null, observedAt: new Date('2026-12-07T15:22:00Z') };
    it('clears the outdated red banner after a newer actual manual inbox delivery', () => {
        expect(combinedMailBannerNotice(health, missing, true, now, true)).toBeNull();
    });
    it('treats a missed automatic slot on sleeping hosting as unconfirmed, not a delivery incident', () => {
        const notice = combinedMailBannerNotice(null, missing, true, now, true);
        expect(notice?.level).toBe('warning');
        expect(notice?.text).toContain('відправлення');
    });
    it('does not use an older manual receipt to erase a newer automated observation', () => {
        const before = { ...health, observedAt: new Date('2026-12-07T15:10:00Z') };
        expect(combinedMailBannerNotice(before, missing, true, now, true)?.level).toBe('warning');
    });
    it('does not clear a newer automated spam observation by recording an older manual receipt late', () => {
        const oldReceipt = { ...health, lastDeliveredAt: new Date('2026-12-07T15:05:00Z') };
        const spam = { ...missing, status: 'spam', incident: 'spam' };
        expect(combinedMailBannerNotice(oldReceipt, spam, true, now, true)?.level).toBe('alert');
    });
    it('keeps real provider rejection or spam as an alert', () => {
        const rejected = { ...health, status: 'provider-rejected', incident: 'provider-rejected' };
        expect(combinedMailBannerNotice(rejected, missing, true, now, true)?.level).toBe('alert');
        const spam = { ...missing, status: 'spam', incident: 'spam' };
        expect(combinedMailBannerNotice(null, spam, true, now, true)?.level).toBe('alert');
    });
    it('keeps the continuous-host behavior and does not call acceptance delivery', () => {
        expect(combinedMailBannerNotice(null, missing, true, now, false)?.level).toBe('alert');
        const waiting = { ...health, status: 'waiting', lastDeliveredAt: null };
        expect(combinedMailBannerNotice(waiting, missing, true, now, true)?.level).toBe('warning');
    });
});
