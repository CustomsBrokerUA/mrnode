import { describe, expect, it } from 'vitest';
import { getInvitationPilot, isInvitationPilotRecipient, matchesInvitationPilot } from '@/lib/invitation-pilot';

const company = '00000000-0000-4000-8000-000000000011';
const email = 'pilot@example.invalid';
const now = new Date('2026-12-07T16:20:00Z');
const env = {
    MRNODE_INVITE_PILOT_ENABLED: '1',
    MRNODE_INVITE_PILOT_COMPANY_ID: company,
    MRNODE_INVITE_PILOT_EMAIL: email,
    MRNODE_INVITE_PILOT_UNTIL: '2026-12-09T18:55:00Z',
};

describe('guarded first-login pilot', () => {
    it('requires a complete explicit opt-in and exact fixed company plus recipient', () => {
        expect(getInvitationPilot({}, now)).toBeNull();
        expect(matchesInvitationPilot(company, email.toUpperCase(), env, now)?.companyId).toBe(company);
        expect(matchesInvitationPilot(company, 'other@example.invalid', env, now)).toBeNull();
        expect(matchesInvitationPilot('00000000-0000-4000-8000-000000000022', email, env, now)).toBeNull();
    });
    it('rejects lists, wildcard or non-UTC configuration', () => {
        expect(getInvitationPilot({ ...env, MRNODE_INVITE_PILOT_COMPANY_ID: company + ',*' }, now)).toBeNull();
        expect(getInvitationPilot({ ...env, MRNODE_INVITE_PILOT_EMAIL: 'broken@' }, now)).toBeNull();
        expect(getInvitationPilot({ ...env, MRNODE_INVITE_PILOT_UNTIL: '2026-12-09T18:55:00' }, now)).toBeNull();
    });
    it('disables at the configured instant, or on explicit switch-off', () => {
        expect(getInvitationPilot(env, new Date(env.MRNODE_INVITE_PILOT_UNTIL))).toBeNull();
        expect(getInvitationPilot({ ...env, MRNODE_INVITE_PILOT_ENABLED: '0' }, now)).toBeNull();
    });
    it('shows onboarding choices only for the named test mailbox', () => {
        expect(isInvitationPilotRecipient(email.toUpperCase(), env, now)).toBe(true);
        expect(isInvitationPilotRecipient('other@example.invalid', env, now)).toBe(false);
        expect(isInvitationPilotRecipient(email, {}, now)).toBe(false);
    });
});
