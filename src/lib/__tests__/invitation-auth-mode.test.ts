import { expect, it } from 'vitest';
import { invitationAuthMode } from '../invitation-pilot';

const ordinary = { companyId: 'synthetic', email: 'colleague@example.invalid', requiresEmailConfirmation: false };
it('requires mailbox proof for an unbound ordinary invitation', () => {
    expect(invitationAuthMode({ ...ordinary, targetUserId: null }, {})).toBe('code');
});
it('preserves the existing addressed-account flow and fails closed for ended pilots', () => {
    expect(invitationAuthMode({ ...ordinary, targetUserId: 'existing' }, {})).toBe('account');
    expect(invitationAuthMode({ ...ordinary, requiresEmailConfirmation: true }, {})).toBe('reissue');
});
