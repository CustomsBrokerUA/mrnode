import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { DEMO_EMAIL, GOOGLE_ADMIN_EMAIL } from './google-auth-policy';

export const RESET_LINK_MINUTES = 15;
export const RESET_LINK_LIFETIME_MS = RESET_LINK_MINUTES * 60_000;
export const RESET_MAIL_RETRY_MS = 60_000;
export const RECOVERY_RESPONSE = 'Якщо ця пошта прив’язана до акаунта й відновлення доступне, надішлемо посилання. Перевірте також папку «Спам».';
export const RESET_LINK_UNAVAILABLE = 'Посилання недійсне або вже використане. Запросіть нове посилання.';
const email = z.string().trim().toLowerCase().max(254).email();
const password = z.string().min(6).max(72);
const token = /^[A-Za-z0-9_-]{43}$/;

export function normalizeRecoveryEmail(value: unknown) {
    const p = email.safeParse(value);
    return p.success ? p.data : null;
}
export function readResetPassword(value: unknown, confirmation: unknown) {
    const p = password.safeParse(value);
    return p.success && p.data === confirmation && Buffer.byteLength(p.data, 'utf8') <= 72 ? p.data : null;
}
export function makeResetToken() {
    return randomBytes(32).toString('base64url');
}
export function readResetToken(value: unknown) {
    return typeof value === 'string' && token.test(value) ? value : null;
}
export function recoveryDigest(kind: 'token' | 'credential', value: string) {
    return createHash('sha256').update(`mrnode-password-reset:${kind}:`).update(value).digest('hex');
}

type RecoveryEnv = Record<string, string | undefined>;
export type RecoveryConfig = { pilotEmail?: string; publicPasswords?: boolean; googleRegistration?: boolean; origin: string };
export function recoveryMayBeRequested(config: RecoveryConfig, email: string) {
    return email !== DEMO_EMAIL && email !== GOOGLE_ADMIN_EMAIL &&
        (email === config.pilotEmail || config.publicPasswords === true || config.googleRegistration === true);
}
export function eligiblePasswordRecoveryUser(config: RecoveryConfig, user: { email: string; role: string; passwordHash: string | null }) {
    const email = normalizeRecoveryEmail(user.email);
    return !!email && !!user.passwordHash && user.role !== 'ADMIN' && email !== DEMO_EMAIL &&
        email !== GOOGLE_ADMIN_EMAIL && (email === config.pilotEmail || config.publicPasswords === true);
}
export function passwordRecoveryCredential(hash: string | null) {
    return recoveryDigest('credential', hash ?? 'google-signup:no-local-password');
}
export function recoveryConfig(env: RecoveryEnv = process.env as RecoveryEnv): RecoveryConfig | null {
    const pilotEmail = normalizeRecoveryEmail(env.MRNODE_PASSWORD_RESET_PILOT_EMAIL);
    const publicPasswords = env.MRNODE_PASSWORD_RESET_PUBLIC === '1';
    const googleRegistration = env.MRNODE_PASSWORD_RESET_GOOGLE_SIGNUP === '1';
    if ((!pilotEmail && !publicPasswords && !googleRegistration) || (env.AUTH_SECRET?.trim().length ?? 0) < 32) return null;
    try {
        const origin = new URL(env.MRNODE_PASSWORD_RESET_ORIGIN?.trim() ?? '');
        if (origin.protocol !== 'https:' || origin.username || origin.password ||
            origin.search || origin.hash || origin.pathname !== '/') return null;
        return { ...(pilotEmail ? { pilotEmail } : {}), ...(publicPasswords ? { publicPasswords } : {}),
            ...(googleRegistration ? { googleRegistration } : {}), origin: origin.origin };
    } catch { return null; }
}
export function buildRecoveryLink(origin: string, value: string) {
    const link = new URL('/reset-password', origin);
    // A fragment does not go to the server in the page request or a referrer.
    link.hash = new URLSearchParams({ token: value }).toString();
    return link.href;
}
