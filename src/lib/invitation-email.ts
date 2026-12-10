import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';

import { EMAIL_CODE_LIFETIME_MS, EMAIL_CODE_RESEND_MS, emailCodeDigest, newEmailCode, verifyEmailCode } from './email-verification-code';

export const INVITE_EMAIL_CODE_MS = EMAIL_CODE_LIFETIME_MS;
export const INVITE_EMAIL_RESEND_MS = EMAIL_CODE_RESEND_MS;
export const newInvitationCode = newEmailCode;

export function secureInvitationCodeHash(invitationId: string, userId: string, code: string) {
    return emailCodeDigest('company-invitation', [invitationId, userId], code);
}

// Keep already issued long codes usable only until their existing expiration.
export function invitationCodeHash(invitationId: string, userId: string, code: string) {
    return createHash('sha256').update(JSON.stringify([invitationId, userId, code])).digest('hex');
}

export function isInvitationCodeValid(invitation: {
    id: string; emailCodeHash: string | null; emailCodeExpiresAt: Date | null;
}, userId: string, value: unknown, now: Date) {
    if (typeof value !== 'string' || !invitation.emailCodeHash || !invitation.emailCodeExpiresAt ||
        invitation.emailCodeExpiresAt <= now) return false;
    if (invitation.emailCodeHash.startsWith('v2:')) {
        return verifyEmailCode('company-invitation', [invitation.id, userId], value, invitation.emailCodeHash);
    }
    const normalized = value.trim().replace(/[ -]/g, '').toUpperCase();
    if (!/^[A-F0-9]{16}$/.test(normalized) || !/^[a-f0-9]{64}$/.test(invitation.emailCodeHash)) return false;
    return timingSafeEqual(
        Buffer.from(invitation.emailCodeHash, 'hex'),
        Buffer.from(invitationCodeHash(invitation.id, userId, normalized), 'hex'),
    );
}

function getMailTransport() {
    const key = process.env.MRNODE_INVITE_MAIL_KEY?.trim();
    const from = process.env.MRNODE_INVITE_MAIL_FROM?.trim();
    // This branch intentionally disables outgoing mail outside the one staging service.
    const onlyRecipient = process.env.MRNODE_GOOGLE_PILOT_EMAIL?.trim().toLowerCase();
    if (!key || !from || !onlyRecipient || process.env.MRNODE_GOOGLE_RECOVERY_E2E !== '1' ||
        process.env.AUTH_URL !== 'https://mrnode-google-pilot.onrender.com' ||
        process.env.RENDER_EXTERNAL_URL !== 'https://mrnode-google-pilot.onrender.com') return null;
    return async (email: string, subject: string, text: string, idempotencyKey?: string) => {
        if (email.trim().toLowerCase() !== onlyRecipient) throw new Error("Staging recipient not allowed");
        const headers: Record<string, string> = {
            Authorization: `Bearer ${key}`, 'Content-Type': 'application/json',
        };
        if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
        let response: Response;
        try {
            response = await fetch('https://api.resend.com/emails', {
                method: 'POST', headers,
                body: JSON.stringify({ from, to: [email], subject, text }),
                cache: 'no-store', signal: AbortSignal.timeout(8_000),
            });
        } catch {
            console.warn('[invite-mail] provider connection failed');
            throw new Error('Confirmation delivery failed');
        }
        if (!response.ok) {
            console.warn('[invite-mail] provider rejected request', { status: response.status });
            throw new Error('Confirmation delivery failed');
        }
    };
}

export function getInvitationMailer() {
    const send = getMailTransport();
    if (!send) return null;
    return async (email: string, code: string) => {
        const formatted = code;
        await send(email, 'Підтвердження пошти для запрошення до MRNode',
            `Ваш код підтвердження: ${formatted}\n\nКод дійсний 15 хвилин. Введіть його на сторінці запрошення в MRNode. Якщо ви не запитували код, проігноруйте цей лист.`);
    };
}

export function getRegistrationMailer() {
    const send = getMailTransport();
    if (!send) return null;
    return (email: string, code: string) =>
        send(email, 'Підтвердження реєстрації в MRNode',
            `Ваш код підтвердження: ${code}\n\nКод дійсний 15 хвилин. Введіть його на сторінці реєстрації MRNode. Якщо ви не реєструвалися, проігноруйте цей лист.`);
}

export function getPasswordRecoveryMailer() {
    const send = getMailTransport();
    if (!send) return null;
    return {
        sendLink: (email: string, link: string) => send(email, 'Відновлення пароля MRNode',
            `Відкрийте посилання, щоб установити новий пароль:\n${link}\n\nПосилання одноразове й діє 15 хвилин. Якщо ви не запитували відновлення, проігноруйте цей лист.`),
        sendChanged: (email: string) => send(email, 'Пароль MRNode змінено',
            'Пароль змінено, попередні сеанси завершено. Якщо ви не змінювали пароль, відновіть доступ із головної сторінки MRNode.'),
    };
}

export function getMailProbePlan(recipient: string | undefined, now = new Date(), kind: "manual" | "automatic" = "manual") {
    const email = recipient?.trim();
    // Exactly one fixed mailbox, never a recipient supplied in a browser request.
    if (!email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return null;
    const hour = now.toISOString().slice(0, 13);
    return {
        email, subject: `[MRNode ${kind === "automatic" ? "automatic delivery check" : "delivery check"}] ${hour}Z`,
        idempotencyKey: `mrnode-invite-probe/${kind === "automatic" ? "auto/" : ""}${hour}`,
    };
}

export async function runInvitationMailProbe(now = new Date(), kind: "manual" | "automatic" = "manual") {
    const send = getMailTransport();
    const plan = getMailProbePlan(process.env.MRNODE_INVITE_MONITOR_TO, now, kind);
    if (!send || !plan) return { kind: "unavailable" as const, error: "Перевірку доставки ще не налаштовано." };
    try {
        await send(plan.email, plan.subject, 'Автоматична перевірка доставки MRNode. Це не код входу.',
            plan.idempotencyKey);
        return { accepted: true as const, subject: plan.subject };
    } catch {
        return { kind: "provider-failure" as const, error: "MRNode не отримав підтвердження надсилання від поштового сервісу." };
    }
}
