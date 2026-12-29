import { notFound } from 'next/navigation';
import {isMobileCabinetRolloutEnabled} from '@/lib/mobile-cabinet-rollout';
import styles from '../admin-register.module.css';
import { currentAccessAdmin } from '@/lib/admin-company-access';
import { journalAction, journalTarget, parseJournalCursor, readAdminJournal } from './journal-data';

export const dynamic = 'force-dynamic';

const path = '/dashboard/admin/journal';
const kyivDate = new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'Europe/Kyiv', dateStyle: 'short', timeStyle: 'short',
});
const link = 'inline-flex min-h-10 items-center rounded-md border border-slate-200 px-3 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-brand-teal dark:border-slate-700 dark:hover:bg-slate-800';

export default async function AdminJournalPage({ searchParams }: {
    searchParams: Promise<{ before?: string | string[] }>;
}) {
    if (!await currentAccessAdmin()) notFound();

    const cursor = parseJournalCursor((await searchParams).before);
    const { rows, older } = await readAdminJournal(cursor);
    const modern=isMobileCabinetRolloutEnabled(true);
    return (
        <section className={modern?styles.root:"w-full min-w-0 max-w-5xl space-y-5"}>
            <header className={modern?styles.header:"space-y-2"}>
                <a className={modern?styles.navLink:link} href="/dashboard/admin">До адмінпанелі</a>
                {modern&&<p className={styles.kicker}>Адміністрування</p>}<h1 className={modern?styles.title:"text-2xl font-semibold"}>Журнал адміндій</h1>
                <p className="text-sm text-slate-600 dark:text-slate-300">
                    Доступи, видалення та дії із синхронізацією. Час за Києвом. Якщо старий запис не містить назви, її не відновлюємо.
                </p>
            </header>
            {rows.length === 0 ? (
                <p className={modern?styles.diagnosticRow:"rounded-lg border p-4"}>Немає записів для показу.</p>
            ) : (
                <ol className={modern?styles.journal:"divide-y rounded-lg border bg-white dark:bg-slate-900"}>
                    {rows.map(row => (
                        <li key={row.id} className="grid min-w-0 gap-1 px-4 py-3 [overflow-wrap:anywhere] sm:grid-cols-[10rem_minmax(0,1fr)_8rem] sm:gap-4">
                            <time className="text-sm text-slate-600 dark:text-slate-300" dateTime={row.at.toISOString()}>{kyivDate.format(row.at)}</time>
                            <div className="min-w-0">
                                <div className="font-medium">{journalAction(row)}</div>
                                <div className="text-sm">{journalTarget(row)}</div>
                                <div className="text-sm text-slate-600 dark:text-slate-300">Хто: {row.actorName?.trim() || 'Ім’я недоступне'}</div>
                            </div>
                            <div className="text-sm">{row.status === 'success' ? 'Виконано' : row.status === 'error' || row.status === 'failed' ? 'Помилка' : 'Не підтверджено'}</div>
                        </li>
                    ))}
                </ol>
            )}
            {(older || cursor) && (
                <nav className="flex flex-wrap gap-2" aria-label="Сторінки журналу">
                    {cursor && <a className={modern?styles.navLink:link} href={path}>До найновіших</a>}
                    {older && <a className={modern?styles.navLink:link} href={`${path}?before=${older}`}>Старіші записи</a>}
                </nav>
            )}
        </section>
    );
}
