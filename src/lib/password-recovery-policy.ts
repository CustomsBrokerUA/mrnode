import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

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
export type RecoveryConfig = { pilotEmail?: string; googleRegistration?: boolean; origin: string };
export function recoveryMayBeRequested(config: RecoveryConfig, email: string) {
    return email === config.pilotEmail || config.googleRegistration === true;
}
export function passwordRecoveryCredential(hash: string | null) {
    return recoveryDigest('credential', hash ?? 'google-signup:no-local-password');
}
export function recoveryConfig(env: RecoveryEnv = process.env as RecoveryEnv) {
    const pilotEmail = normalizeRecoveryEmail(env.MRNODE_PASSWORD_RESET_PILOT_EMAIL);
    // Empty or malformed config disables recovery, not ordinary credential login.
    const googleRegistration = env.MRNODE_PASSWORD_RESET_GOOGLE_SIGNUP === "1";
    if ((!pilotEmail && !googleRegistration) || (env.AUTH_SECRET?.trim().length ?? 0) < 32) return null;
    try {
        const origin = new URL(env.MRNODE_PASSWORD_RESET_ORIGIN?.trim() ?? '');
        if (origin.protocol !== 'https:' || origin.username || origin.password ||
            origin.search || origin.hash || origin.pathname !== '/') return null;
        return { pilotEmail: pilotEmail ?? undefined, ...(googleRegistration ? { googleRegistration } : {}), origin: origin.origin };
    } catch { return null; }
}
export function buildRecoveryLink(origin: string, value: string) {
    const link = new URL('/reset-password', origin);
    // A fragment does not go to the server in the page request or a referrer.
    link.hash = new URLSearchParams({ token: value }).toString();
    return link.href;
}
