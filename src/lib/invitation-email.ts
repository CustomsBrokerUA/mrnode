import 'server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const INVITE_EMAIL_CODE_MS = 15 * 60_000;
export const INVITE_EMAIL_RESEND_MS = 60_000;

export function newInvitationCode() {
    return randomBytes(8).toString('hex').toUpperCase();
}

export function invitationCodeHash(invitationId: string, userId: string, code: string) {
    return createHash('sha256').update(JSON.stringify([invitationId, userId, code])).digest('hex');
}

export function isInvitationCodeValid(invitation: {
    id: string; emailCodeHash: string | null; emailCodeExpiresAt: Date | null;
}, userId: string, value: unknown, now: Date) {
    if (typeof value !== 'string' || !invitation.emailCodeHash || !invitation.emailCodeExpiresAt ||
        invitation.emailCodeExpiresAt <= now) return false;
    const normalized = value.trim().replace(/[ -]/g, '').toUpperCase();
    if (!/^[A-F0-9]{16}$/.test(normalized) || !/^[a-f0-9]{64}$/.test(invitation.emailCodeHash)) return false;
    return timingSafeEqual(
        Buffer.from(invitation.emailCodeHash, 'hex'),
        Buffer.from(invitationCodeHash(invitation.id, userId, normalized), 'hex'),
    );
}

export function getInvitationMailer() {
    const key = process.env.MRNODE_INVITE_MAIL_KEY?.trim();
    const from = process.env.MRNODE_INVITE_MAIL_FROM?.trim();
    if (!key || !from) return null;
    return async (email: string, code: string) => {
        const formatted = code.match(/.{4}/g)?.join(' ') ?? code;
        const response = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                from, to: [email], subject: 'Підтвердження пошти для запрошення до MRNode',
                text: `Ваш код підтвердження: ${formatted}\n\nКод дійсний 15 хвилин. Введіть його на сторінці запрошення в MRNode. Якщо ви не запитували код, проігноруйте цей лист.`,
            }),
            cache: 'no-store',
            signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new Error('Confirmation delivery failed');
    };
}
