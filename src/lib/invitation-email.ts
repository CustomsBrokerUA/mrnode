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

function getMailTransport() {
    const key = process.env.MRNODE_INVITE_MAIL_KEY?.trim();
    const from = process.env.MRNODE_INVITE_MAIL_FROM?.trim();
    if (!key || !from) return null;
    return async (email: string, subject: string, text: string, idempotencyKey?: string) => {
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
        const formatted = code.match(/.{4}/g)?.join(' ') ?? code;
        await send(email, 'Підтвердження пошти для запрошення до MRNode',
            `Ваш код підтвердження: ${formatted}\n\nКод дійсний 15 хвилин. Введіть його на сторінці запрошення в MRNode. Якщо ви не запитували код, проігноруйте цей лист.`);
    };
}

export function getMailProbePlan(recipient: string | undefined, now = new Date()) {
    const email = recipient?.trim();
    // Exactly one fixed mailbox, never a recipient supplied in a browser request.
    if (!email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) return null;
    const hour = now.toISOString().slice(0, 13);
    return {
        email, subject: `[MRNode delivery check] ${hour}Z`,
        idempotencyKey: `mrnode-invite-probe/${hour}`,
    };
}

export async function runInvitationMailProbe(now = new Date()) {
    const send = getMailTransport();
    const plan = getMailProbePlan(process.env.MRNODE_INVITE_MONITOR_TO, now);
    if (!send || !plan) return { kind: "unavailable" as const, error: "Перевірку доставки ще не налаштовано." };
    try {
        await send(plan.email, plan.subject, 'Автоматична перевірка доставки MRNode. Це не код входу.',
            plan.idempotencyKey);
        return { accepted: true as const, subject: plan.subject };
    } catch {
        return { kind: "provider-failure" as const, error: "MRNode не отримав підтвердження надсилання від поштового сервісу." };
    }
}
