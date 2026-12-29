import { currentAccessAdmin } from '@/lib/admin-company-access';
import {isMobileCabinetRolloutEnabled} from '@/lib/mobile-cabinet-rollout';
import styles from '../admin-register.module.css';
import { AdminBackLink } from '../_components/admin-back-link';
import { notFound } from 'next/navigation';
import { isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';
import { readAutomaticMailHealth, readMailHealth } from '@/lib/invitation-mail-health-store';
import { MailCheck } from './mail-check';
import { activeMailMonitorEnabled } from '@/lib/active-mail-monitor';
import { activeObserverConfig } from '@/lib/active-mail-observer-pull';
import { isOnlineOnlyBackgroundSync } from '@/lib/background-sync-mode';

export default async function MailCheckPage() {
    if (!(await isInviteMailMonitorOperator())) notFound();
    const enabled = Boolean(process.env.MRNODE_MAIL_OBSERVER_KEY);
    const [health, automatic, admin] = await Promise.all([readMailHealth(), enabled ? readAutomaticMailHealth() : null, currentAccessAdmin()]);
    const activeOnly = activeMailMonitorEnabled();
    const labels: Record<string, string> = {
        delivered: 'Лист знайдено у вхідних',
        spam: 'Лист потрапив у спам',
        'not-delivered': isOnlineOnlyBackgroundSync() ? 'Автоматичний лист не знайдено; відправлення не підтверджено' : 'Контрольний лист не знайдено',
        'check-unavailable': 'Не вдалося перевірити Gmail',
    };
    labels.sending = 'Готуємо контрольний лист';
    labels.waiting = 'Лист прийнято, очікуємо перевірки Gmail';
    labels['provider-rejected'] = 'Resend не підтвердив відправку';
    if (activeOnly && automatic?.probeAcceptedAt) labels['not-delivered'] = 'Gmail не знайшов підтверджено відправлений контрольний лист';
    const checkedAt = automatic && new Intl.DateTimeFormat('uk-UA', {
        dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv',
    }).format(automatic.observedAt);
    const modern=isMobileCabinetRolloutEnabled(true);
    return <div className={modern?styles.root:"space-y-4"}>
        {admin && <AdminBackLink />}
        {modern&&<header className={styles.header}><p className={styles.kicker}>Діагностика</p><h1 className={styles.title}>Перевірка доставки пошти</h1></header>}
        {enabled && <section aria-label="Автоматична перевірка" className={modern?styles.diagnosticSurface:"rounded-lg border p-4 text-sm"}>
            <h2 className="font-semibold">{activeOnly ? "Перевірка Gmail під час активності" : "Автоматична перевірка Gmail"}</h2>
            <p>{automatic ? (labels[automatic.status] ?? 'Немає результату') : 'Очікуємо першого результату.'}</p>
            {activeOnly && <p>Поза активним сеансом перевірка не запускається. {!activeObserverConfig() && "Автоматична перевірка очікує налаштування Gmail."}</p>}
            {checkedAt && <p>Остання перевірка: {checkedAt} (Київ)</p>}
        </section>}
        <MailCheck activeSubject={health?.subject || undefined}
        acceptedAt={health?.probeAcceptedAt?.toISOString()}
        checkStatus={health?.status || undefined} />
    </div>;
}
