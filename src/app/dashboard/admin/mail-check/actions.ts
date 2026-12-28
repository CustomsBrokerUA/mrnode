'use server';
import { isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';
import { runInvitationMailProbe } from '@/lib/invitation-email';
import { activeMailMonitorEnabled } from '@/lib/active-mail-monitor';
import { isOnlineOnlyBackgroundSync } from '@/lib/background-sync-mode';
import { combinedMailBannerNotice } from '@/lib/invitation-mail-banner';
import { MAILBOX_OUTCOMES, readAutomaticMailHealth, readMailHealth, recordProbeMailbox, recordProbeSubmission } from '@/lib/invitation-mail-health-store';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

export async function getInviteMailBanner() {
    if (!(await isInviteMailMonitorOperator())) return null;
    try {
        const enabled = Boolean(process.env.MRNODE_MAIL_OBSERVER_KEY);
        const [manual, automatic] = await Promise.all([readMailHealth(), enabled ? readAutomaticMailHealth() : null]);
        return combinedMailBannerNotice(manual, automatic, enabled, new Date(), isOnlineOnlyBackgroundSync(), activeMailMonitorEnabled());
    } catch {
        return { level: 'warning' as const, text: 'Не вдалося прочитати стан перевірки пошти.' };
    }
}

export async function sendMonitorProbe() {
    if (!(await isInviteMailMonitorOperator())) return { error: 'Доступ заборонено.' };
    const started = new Date();
    const result = await runInvitationMailProbe(started);
    await recordProbeSubmission(started, new Date(), result);
    revalidatePath('/dashboard', 'layout');
    return result;
}

const observationSchema = z.object({
    subject: z.string().regex(/^\[MRNode delivery check\] \d{4}-\d{2}-\d{2}T\d{2}Z$/),
    mailbox: z.enum(MAILBOX_OUTCOMES),
    receivedAt: z.string().datetime().optional(),
});

export async function saveProbeMailboxObservation(input: unknown) {
    if (!(await isInviteMailMonitorOperator())) return { error: 'Доступ заборонено.' };
    const observation = observationSchema.safeParse(input);
    if (!observation.success) return { error: 'Перевірте тему листа й час його надходження.' };
    const { subject, mailbox, receivedAt } = observation.data;
    if ((mailbox === 'inbox' || mailbox === 'spam') !== Boolean(receivedAt)) {
        return { error: 'Вкажіть час надходження знайденого листа.' };
    }
    try {
        const result = await recordProbeMailbox(subject, mailbox, receivedAt ? new Date(receivedAt) : undefined);
        if (result.result === 'stale') return { error: 'Ця перевірка вже не поточна. Оновіть сторінку.' };
        if (result.result === 'waiting') return { error: 'Ще не минуло 10 хвилин після надсилання.' };
        revalidatePath('/dashboard', 'layout');
        return { saved: true, notify: result.notify ?? null };
    } catch {
        return { error: 'Не вдалося зберегти результат. Перевірте час надходження листа.' };
    }
}
