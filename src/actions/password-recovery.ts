'use server';

import { after } from 'next/server';
import { db } from '@/lib/db';
import { getPasswordRecoveryMailer } from '@/lib/invitation-email';
import { consumeRecoveryLink, issueRecoveryLink } from '@/lib/password-recovery';
import {
    normalizeRecoveryEmail, readResetPassword, recoveryConfig, recoveryMayBeRequested, RECOVERY_RESPONSE, RESET_LINK_UNAVAILABLE,
} from '@/lib/password-recovery-policy';

export async function requestPasswordRecovery(input: unknown) {
    const email = normalizeRecoveryEmail(input);
    if (!email) return { ok: false as const, message: 'Вкажіть дійсну електронну пошту.' };

    // The response does not wait for the database or provider and is identical
    // for every valid address, regardless of account existence or delivery.
    after(async () => {
        const config = recoveryConfig();
        const mailer = getPasswordRecoveryMailer();
        const diagnostic = process.env.RENDER_EXTERNAL_URL === 'https://mrnode-google-pilot.onrender.com' &&
            process.env.MRNODE_GOOGLE_RECOVERY_E2E === '1';
        const record = (status: string) => { if (diagnostic) console.info('[google-recovery-stage]', status); };
        if (diagnostic && email !== process.env.MRNODE_GOOGLE_PILOT_EMAIL?.trim().toLowerCase()) {
            record('outside-test-account');
            return;
        }
        if (!config) { record('configuration-unavailable'); return; }
        if (!mailer) { record('mail-transport-unavailable'); return; }
        if (!recoveryMayBeRequested(config, email)) { record('configuration-ineligible'); return; }
        try {
            if (diagnostic) {
                const fixture = await db.user.findUnique({ where: { email }, select: {
                    passwordHash: true, role: true, googleIdentity: { select: { canRecoverByEmail: true } },
                } });
                record(!fixture ? 'fixture-missing' : fixture.role === 'ADMIN' ? 'fixture-excluded' :
                    fixture.passwordHash ? 'fixture-with-password' :
                    fixture.googleIdentity?.canRecoverByEmail ? 'fixture-recoverable' : 'fixture-not-recoverable');
            }
            const accepted = await issueRecoveryLink(db, config, email, async (recipient, link) => {
                record('provider-request');
                await mailer.sendLink(recipient, link);
                record('provider-accepted');
            });
            if (!accepted) record('link-not-sent');
        } catch {
            record('processing-error');
            console.warn('[password-recovery] request could not be processed');
        }
    });
    return { ok: true as const, message: RECOVERY_RESPONSE };
}

export async function resetPasswordFromLink(token: unknown, password: unknown, confirmation: unknown) {
    if (!readResetPassword(password, confirmation)) {
        return { ok: false as const, message: 'Введіть однакові паролі від 6 символів (не більше 72 байтів). Якщо пароль дуже довгий, скоротіть його.' };
    }
    const config = recoveryConfig();
    if (!config) return { ok: false as const, message: RESET_LINK_UNAVAILABLE };
    try {
        const result = await consumeRecoveryLink(db, config, token, password, confirmation);
        if (!result.ok) return { ok: false as const, message: RESET_LINK_UNAVAILABLE };
        after(async () => {
            try { await getPasswordRecoveryMailer()?.sendChanged(result.email); }
            catch { console.warn('[password-recovery] change notice could not be sent'); }
        });
        return { ok: true as const };
    } catch {
        console.warn('[password-recovery] password could not be changed');
        return { ok: false as const, message: 'Не вдалося змінити пароль. Спробуйте ще раз.' };
    }
}
