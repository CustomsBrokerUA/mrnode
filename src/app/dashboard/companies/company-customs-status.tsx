import Link from 'next/link';
import type { CompanyCustomsStatus } from '@/lib/company-customs-status';

const labels: Record<CompanyCustomsStatus['state'], string> = {
    'not-configured': 'Токен не додано',
    configured: 'Токен збережено. Поточний доступ не підтверджено',
    confirmed: 'Доступ до митниці підтверджено',
    denied: 'Митниця відхилила доступ',
    'initiator-not-registered': 'Митниця не знайшла ініціатора запиту в обліковій картці підприємства',
    attention: 'Фонове завантаження призупинено. Не вдалося перевірити доступ',
    inactive: 'Компанія неактивна',
    unavailable: 'Стан тимчасово недоступний',
};

const kyivDate = new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kyiv', day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function CompanyCustomsConnection({
    status, active, role, showAction = true,
}: {
    status: CompanyCustomsStatus;
    active: boolean;
    role: 'OWNER' | 'MEMBER' | 'VIEWER';
    showAction?: boolean;
}) {
    const actionable = status.state === 'not-configured' || (status.state === 'attention' || status.state === 'denied' || status.state === 'initiator-not-registered');
    const roleCanEdit = role === 'OWNER';
    return (
        <div className={`min-w-0 rounded-lg border p-3 text-sm ${actionable
            ? 'border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-100'
            : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100'}`}>
            <p className="font-semibold">Підключення до митниці</p>
            <p className="mt-1 break-words">{labels[status.state]}</p>
            {status.lastSuccessfulAt ? (
                <p className="mt-1 text-xs">Остання успішна перевірка списку МД:{' '}
                    <time dateTime={status.lastSuccessfulAt}>{kyivDate.format(new Date(status.lastSuccessfulAt))} за Києвом</time>
                </p>
            ) : status.state === 'configured' ? (
                <p className="mt-1 text-xs">Успішних перевірок списку МД ще не зафіксовано.</p>
            ) : null}
            {showAction && roleCanEdit && status.state === 'initiator-not-registered' && (
                <p className="mt-1 text-xs">У «Моїй акредитації» звірте особу, яка створила токен, із карткою підприємства.</p>
            )}
            {showAction && actionable && (roleCanEdit && active ? (
                <Link href="/dashboard/settings?section=company#customs-token"
                    className="mt-1 inline-flex min-h-11 items-center font-semibold underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-brand-teal">
                    {status.state === 'not-configured' ? 'Додати токен' : 'Перевірити налаштування токена'}
                </Link>
            ) : (
                <p className="mt-1 text-xs">{roleCanEdit
                    ? 'Зробіть цю компанію активною, щоб відкрити налаштування токена.'
                    : 'Зверніться до власника компанії.'}</p>
            ))}
        </div>
    );
}
