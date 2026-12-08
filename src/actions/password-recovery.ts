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
        if (!config || !mailer || !recoveryMayBeRequested(config, email)) return;
        try { await issueRecoveryLink(db, config, email, mailer.sendLink); }
        catch { console.warn('[password-recovery] request could not be processed'); }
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
