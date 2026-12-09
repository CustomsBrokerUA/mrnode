import { describe, expect, it } from 'vitest';
import { buildRecoveryLink, eligiblePasswordRecoveryUser, makeResetToken, normalizeRecoveryEmail, readResetPassword, readResetToken, recoveryConfig, recoveryDigest } from '../password-recovery-policy';
import { sessionVersionMatches } from '../session-version';

describe('password recovery policy', () => {
    const prod = { MRNODE_PASSWORD_RESET_PILOT_EMAIL: '  Pilot@Example.test  ',
        AUTH_SECRET: 'a'.repeat(40), MRNODE_PASSWORD_RESET_ORIGIN: 'https://app.example.test/' };
    it('is disabled without an explicit single pilot address, a strong secret, and a configured HTTPS origin', () => {
        expect(recoveryConfig(prod)).toEqual({ pilotEmail: 'pilot@example.test', origin: 'https://app.example.test' });
        for (const value of ['', 'http://app.example.test', 'https://app.example.test/?redirect=1', 'https://app.example.test/folder', 'https://user@app.example.test']) {
            expect(recoveryConfig({ ...prod, MRNODE_PASSWORD_RESET_ORIGIN: value })).toBeNull();
        }
        expect(recoveryConfig({ ...prod, AUTH_SECRET: 'short' })).toBeNull();
        expect(recoveryConfig({ ...prod, MRNODE_PASSWORD_RESET_PILOT_EMAIL: 'a@e.test,b@e.test' })).toBeNull();
    });
    it('requires exact authorization and excludes the demo, legacy administrator and Google-only accounts', () => {
        const { MRNODE_PASSWORD_RESET_PILOT_EMAIL: _, ...withoutPilot } = prod;
        const publicConfig = recoveryConfig({ ...withoutPilot, MRNODE_PASSWORD_RESET_PUBLIC: '1' })!;
        expect(publicConfig).toEqual({ publicPasswords: true, origin: 'https://app.example.test' });
        expect(recoveryConfig({ ...withoutPilot, MRNODE_PASSWORD_RESET_PUBLIC: 'true' })).toBeNull();
        const user = { role: 'BROKER', email: 'existing@example.test', passwordHash: 'hash' };
        expect(eligiblePasswordRecoveryUser(publicConfig, user)).toBe(true);
        expect(eligiblePasswordRecoveryUser(recoveryConfig(prod)!, user)).toBe(false);
        for (const excluded of [{ role: 'ADMIN' }, { email: ' ANDRII@BROKERUA.COM ' }, { email: 'test@gmail.com' }, { passwordHash: null }]) {
            expect(eligiblePasswordRecoveryUser(publicConfig, { ...user, ...excluded })).toBe(false);
        }
    });
    it('keeps the single-use secret in the URL fragment and separates digests', () => {
        const token = makeResetToken();
        expect(readResetToken(token)).toBe(token);
        expect(readResetToken(token + 'A')).toBeNull();
        expect(readResetToken(null)).toBeNull();
        expect(makeResetToken()).not.toBe(token);
        const link = new URL(buildRecoveryLink('https://app.example.test', token));
        expect(link.pathname).toBe('/reset-password');
        expect(link.search).toBe('');
        expect(new URLSearchParams(link.hash.slice(1)).get('token')).toBe(token);
        expect(recoveryDigest('token', token)).toHaveLength(64);
        expect(recoveryDigest('token', token)).not.toBe(recoveryDigest('credential', token));
    });
    it('shares normalization and honors the bcrypt byte boundary without truncating', () => {
        expect(normalizeRecoveryEmail(' PILOT@Example.test ')).toBe('pilot@example.test');
        expect(normalizeRecoveryEmail('no address')).toBeNull();
        expect(readResetPassword('пароль', 'пароль')).toBe('пароль');
        expect(readResetPassword('я'.repeat(36), 'я'.repeat(36))).toHaveLength(36);
        expect(readResetPassword('я'.repeat(37), 'я'.repeat(37))).toBeNull();
        expect(readResetPassword('correct', 'different')).toBeNull();
    });
    it('keeps existing sessions until a reset, then requires the new signed version', () => {
        expect(sessionVersionMatches(0, undefined)).toBe(true);
        expect(sessionVersionMatches(0, 0)).toBe(true);
        expect(sessionVersionMatches(1, undefined)).toBe(false);
        expect(sessionVersionMatches(1, 0)).toBe(false);
        expect(sessionVersionMatches(1, '1')).toBe(false);
        expect(sessionVersionMatches(1, 1)).toBe(true);
        expect(sessionVersionMatches(1, null)).toBe(false);
    });
});
