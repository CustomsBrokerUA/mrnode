import 'server-only';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const EMAIL_CODE_LIFETIME_MS = 15 * 60_000;
export const EMAIL_CODE_RESEND_MS = 60_000;
export const EMAIL_CODE_MAX_ATTEMPTS = 5;
export const EMAIL_CODE_MAX_SENDS = 3;

export function hasEmailCodeSecret() {
    return (process.env.MRNODE_EMAIL_CODE_SECRET?.trim() || process.env.AUTH_SECRET?.trim() || '').length >= 32;
}

export function newEmailCode() {
    return String(randomInt(1_000_000)).padStart(6, '0');
}

type Purpose = 'company-invitation' | 'registration';

export function emailCodeDigest(purpose: Purpose, binding: string[], code: string) {
    const key = process.env.MRNODE_EMAIL_CODE_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
    if (!key || key.length < 32) throw new Error('Email verification secret is not configured');
    return 'v2:' + createHmac('sha256', key).update(JSON.stringify([purpose, ...binding, code])).digest('hex');
}

export function verifyEmailCode(purpose: Purpose, binding: string[], code: unknown, digest: string | null) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim()) || !digest || !/^v2:[a-f0-9]{64}$/.test(digest)) return false;
    if (!hasEmailCodeSecret()) return false;
    const expected = emailCodeDigest(purpose, binding, code.trim());
    return timingSafeEqual(Buffer.from(digest), Buffer.from(expected));
}
