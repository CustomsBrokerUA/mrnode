import { currentAccessAdmin } from '@/lib/admin-company-access';
import { AdminBackLink } from '../_components/admin-back-link';
import { notFound } from 'next/navigation';
import { isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';
import { readAutomaticMailHealth, readMailHealth } from '@/lib/invitation-mail-health-store';
import { MailCheck } from './mail-check';
import { isOnlineOnlyBackgroundSync } from '@/lib/background-sync-mode';

export default async function MailCheckPage() {
    if (!(await isInviteMailMonitorOperator())) notFound();
    const enabled = Boolean(process.env.MRNODE_MAIL_OBSERVER_KEY);
    const [health, automatic, admin] = await Promise.all([readMailHealth(), enabled ? readAutomaticMailHealth() : null, currentAccessAdmin()]);
    const labels: Record<string, string> = {
        delivered: 'Лист знайдено у вхідних',
        spam: 'Лист потрапив у спам',
        'not-delivered': isOnlineOnlyBackgroundSync() ? 'Автоматичний лист не знайдено; відправлення не підтверджено' : 'Контрольний лист не знайдено',
        'check-unavailable': 'Не вдалося перевірити Gmail',
    };
    const checkedAt = automatic && new Intl.DateTimeFormat('uk-UA', {
        dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv',
    }).format(automatic.observedAt);
    return <div className="space-y-4">
        {admin && <AdminBackLink />}
        {enabled && <section aria-label="Автоматична перевірка" className="rounded-lg border p-4 text-sm">
            <h2 className="font-semibold">Автоматична перевірка Gmail</h2>
            <p>{automatic ? (labels[automatic.status] ?? 'Немає результату') : 'Очікуємо першого результату.'}</p>
            {checkedAt && <p>Остання перевірка: {checkedAt} (Київ)</p>}
        </section>}
        <MailCheck activeSubject={health?.subject || undefined}
        acceptedAt={health?.probeAcceptedAt?.toISOString()}
        checkStatus={health?.status || undefined} />
    </div>;
}
