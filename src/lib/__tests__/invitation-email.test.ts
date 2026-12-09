// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { getInvitationMailer, getMailProbePlan, runInvitationMailProbe, invitationCodeHash, secureInvitationCodeHash, isInvitationCodeValid, newInvitationCode } from '@/lib/invitation-email';
import { readInviteToken } from '@/lib/invitation-token';

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('first-login invitation', () => {
    it('keeps only a generated invitation ID in the login redirect', () => {
        const token = '12ab'.repeat(16);
        expect(readInviteToken(token)).toBe(token);
        expect(readInviteToken([token])).toBeUndefined();
        expect(readInviteToken('//example.invalid')).toBeUndefined();
        expect(readInviteToken('abc')).toBeUndefined();
    });

    it('validates a current code for the intended invitation and account', () => {
        const now = new Date('2026-12-07T15:00:00Z');
        const code = 'ABCDEF0123456789';
        const invitation = {
            id: 'invitation', emailCodeHash: invitationCodeHash('invitation', 'new-user', code),
            emailCodeExpiresAt: new Date(now.getTime() + 1000),
        };
        expect(newInvitationCode()).toMatch(/^\d{6}$/);
        expect(isInvitationCodeValid(invitation, 'new-user', 'abcd ef01-2345 6789', now)).toBe(true);
        expect(isInvitationCodeValid(invitation, 'new-user', code, invitation.emailCodeExpiresAt)).toBe(false);
        expect(isInvitationCodeValid(invitation, 'other-user', code, now)).toBe(false);
        expect(isInvitationCodeValid({ ...invitation, id: 'another-invitation' }, 'new-user', code, now)).toBe(false);
    });

    it('binds six digits to the exact account and invite, preserving leading zero', () => {
        vi.stubEnv('MRNODE_EMAIL_CODE_SECRET', 'test-only-signing-secret-with-at-least-32-bytes');
        const now = new Date('2026-12-07T15:00:00Z');
        const code = '012345';
        const invite = { id: 'invite', emailCodeHash: secureInvitationCodeHash('invite', 'viewer', code),
            emailCodeExpiresAt: new Date(+now + 1000) };
        expect(isInvitationCodeValid(invite, 'viewer', code, now)).toBe(true);
        expect(isInvitationCodeValid(invite, 'viewer', '12345', now)).toBe(false);
        expect(isInvitationCodeValid(invite, 'other', code, now)).toBe(false);
        expect(isInvitationCodeValid(invite, 'viewer', code, invite.emailCodeExpiresAt)).toBe(false);
    });

    it('does not attempt delivery without explicit mail configuration', () => {
        vi.stubEnv('MRNODE_INVITE_MAIL_KEY', '');
        vi.stubEnv('MRNODE_INVITE_MAIL_FROM', '');
        expect(getInvitationMailer()).toBeNull();
    });

    it('sends only to the provided address and surfaces a provider failure', async () => {
        vi.stubEnv('MRNODE_INVITE_MAIL_KEY', 'test-only');
        vi.stubEnv('MRNODE_INVITE_MAIL_FROM', 'invites@example.invalid');
        const fetch = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
        vi.stubGlobal('fetch', fetch);
        const send = getInvitationMailer()!;
        await send('recipient@example.invalid', '012345');
        const body = JSON.parse(fetch.mock.calls[0][1].body);
        expect(body.to).toEqual(['recipient@example.invalid']);
        expect(body.text).toContain('012345');
        expect(body.text).not.toContain('012 345');
        await expect(send('recipient@example.invalid', 'ABCDEF0123456789')).rejects.toThrow();
    });
    it('uses the same transport and stable hourly identity without sending a login code', async () => {
        vi.stubEnv('MRNODE_INVITE_MAIL_KEY', 'test-only');
        vi.stubEnv('MRNODE_INVITE_MAIL_FROM', 'invites@example.invalid');
        vi.stubEnv('MRNODE_INVITE_MONITOR_TO', 'canary@example.invalid');
        const fetch = vi.fn().mockResolvedValue({ ok: true });
        vi.stubGlobal('fetch', fetch);
        const time = new Date('2026-12-07T15:00:00Z');
        const result = await runInvitationMailProbe(time);
        expect(result).toEqual({ accepted: true, subject: '[MRNode delivery check] 2026-12-07T15Z' });
        const [url, request] = fetch.mock.calls[0];
        expect(url).toBe('https://api.resend.com/emails');
        expect(request.headers['Idempotency-Key']).toBe('mrnode-invite-probe/2026-12-07T15');
        expect(JSON.parse(request.body)).toMatchObject({
            from: 'invites@example.invalid', to: ['canary@example.invalid'],
            text: 'Автоматична перевірка доставки MRNode. Це не код входу.',
        });
        expect(getMailProbePlan('canary@example.invalid', new Date('2026-12-07T15:59:00Z'))?.idempotencyKey)
            .toBe(request.headers['Idempotency-Key']);
        expect(getMailProbePlan('a@example.invalid,b@example.invalid', time)).toBeNull();
    });

    it('does not attempt a test message when no fixed inbox is configured', async () => {
        vi.stubEnv('MRNODE_INVITE_MAIL_KEY', 'test-only');
        vi.stubEnv('MRNODE_INVITE_MAIL_FROM', 'invites@example.invalid');
        vi.stubEnv('MRNODE_INVITE_MONITOR_TO', '');
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        expect(await runInvitationMailProbe()).toHaveProperty('error');
        expect(fetch).not.toHaveBeenCalled();
    });
});
