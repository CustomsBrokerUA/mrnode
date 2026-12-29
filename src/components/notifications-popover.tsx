'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, Check, X } from 'lucide-react';
import { Button } from '@/components/ui';
import { dismissNotification, getUserNotifications, markNotificationAsRead, respondToNotificationInvitation } from '@/actions/notifications';
import type { InboxNotification, NotificationInbox, NotificationStatus, NotificationView } from '@/lib/notification-inbox';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { MobileWorkspaceSheet } from '@/app/dashboard/mobile/workspace-sheet';
import mobileStyles from '@/app/dashboard/mobile/workspace-mobile.module.css';
import { toast } from 'sonner';

const states: Record<NotificationStatus, string> = {
    notice: '', pending: 'Очікує відповіді', verification: 'Відкрийте початкове посилання, щоб підтвердити пошту.',
    reissue: 'Попросіть власника компанії надіслати нове запрошення.',
    expired: 'Строк дії минув', cancelled: 'Скасовано', accepted: 'Прийнято', rejected: 'Відхилено', unavailable: 'Більше не доступне',
};
const kyivDate = new Intl.DateTimeFormat('uk-UA', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Kyiv',
});
const empty: NotificationInbox = { notifications: [], unreadCount: 0, hasMore: false };

export default function NotificationsPopover({ mobileSheet = false }: { mobileSheet?: boolean } = {}) {
    const [open, setOpen] = useState(false);
    const [view, setView] = useState<NotificationView>('inbox');
    const [page, setPage] = useState(1);
    const [inbox, setInbox] = useState(empty);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const latest = useRef(0);
    const wrapper = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const firstControl = useRef<HTMLButtonElement>(null);
    const router = useRouter();

    const refresh = useCallback(async () => {
        const request = ++latest.current;
        try {
            const result = await getUserNotifications(view, page);
            if (request !== latest.current) return;
            if ('error' in result) { setError(result.error); return; }
            setError('');
            setInbox(result);
            if (page > 1 && !result.notifications.length) setPage(page - 1);
        } catch {
            if (request === latest.current) setError('Не вдалося завантажити сповіщення.');
        } finally {
            if (request === latest.current) setLoading(false);
        }
    }, [view, page]);

    useEffect(() => {
        void refresh();
        const interval = window.setInterval(() => { if (!document.hidden && !busyRef.current) void refresh(); }, 30_000);
        return () => { ++latest.current; window.clearInterval(interval); };
    }, [refresh]);

    useEffect(() => {
        if (!open || mobileSheet) return;
        firstControl.current?.focus();
        const onMouse = (event: MouseEvent) => { if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false); };
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            setOpen(false);
            trigger.current?.focus();
        };
        document.addEventListener('mousedown', onMouse);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('mousedown', onMouse);
            document.removeEventListener('keydown', onKey);
        };
    }, [open, mobileSheet]);

    function show(next: NotificationView) {
        if (next !== view) { ++latest.current; setLoading(true); setView(next); setPage(1); }
    }

    async function act(notification: InboxNotification, action: 'dismiss' | 'read' | 'accept' | 'reject') {
        if (busyRef.current) return;
        busyRef.current = true;
        ++latest.current;
        setBusy(true);
        try {
            const result = action === 'dismiss' ? await dismissNotification(notification.id)
                : action === 'read' ? await markNotificationAsRead(notification.id)
                : await respondToNotificationInvitation(notification.id, action);
            if ('error' in result) {
                toast.error(result.error || 'Не вдалося виконати дію.');
            } else if (action === 'dismiss') {
                toast.success(notification.status === 'pending'
                    ? 'Приховано зі списку. Запрошення не відхилено; воно доступне в історії.'
                    : 'Сповіщення приховано зі списку.');
            } else if (action === 'accept') {
                toast.success('Запрошення прийнято.');
                if ('archiveHref' in result && typeof result.archiveHref === 'string') {
                    setOpen(false);
                    router.push(result.archiveHref);
                } else {
                    router.refresh();
                }
            } else if (action === 'reject') {
                toast.success('Запрошення відхилено.');
            }
        } catch {
            toast.error('Не вдалося виконати дію. Спробуйте ще раз.');
        } finally {
            // Other tabs may have completed or cancelled this invite.
            await refresh();
            busyRef.current = false;
            setBusy(false);
            if (action === 'dismiss' && open) requestAnimationFrame(() => firstControl.current?.focus());
        }
    }

    const listing = <>
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-2 dark:border-slate-700">
            <Button ref={firstControl} type="button" size="sm" variant={view === 'inbox' ? 'primary' : 'outline'}
                aria-pressed={view === 'inbox'} disabled={busy} onClick={() => show('inbox')}>Вхідні</Button>
            <Button type="button" size="sm" variant={view === 'history' ? 'primary' : 'outline'}
                aria-pressed={view === 'history'} disabled={busy} onClick={() => show('history')}>Історія</Button>
            {inbox.unreadCount > 0 && <span className="text-xs text-slate-600 dark:text-slate-300">Непрочитаних: {inbox.unreadCount}</span>}
        </div>
        <div className="space-y-2 p-2">
            {error && <div className="space-y-2 p-2 text-sm">
                <p role="alert">{error}</p>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void refresh()}>Оновити</Button>
            </div>}
            {loading ? <p role="status" className="p-3 text-sm">Завантажуємо сповіщення…</p>
                : !error && !inbox.notifications.length ? <p className="p-4 text-sm text-slate-500">
                    {view === 'inbox' ? 'Немає сповіщень у вхідних.' : 'Історія сповіщень порожня.'}
                </p> : null}
            {!loading && inbox.notifications.map(item => (
                <article key={item.id} className="relative rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                    {view === 'inbox' && <button type="button" disabled={busy} onClick={() => void act(item, 'dismiss')}
                        aria-label={`Приховати сповіщення: ${item.title}`} title="Приховати сповіщення"
                        className="absolute end-1 top-1 flex size-11 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2 dark:text-slate-300 dark:hover:bg-slate-800">
                        <X size={17} aria-hidden="true" />
                    </button>}
                    <p className={`break-words text-sm font-semibold ${view === 'inbox' ? 'pe-10' : ''}`}>{item.title}</p>
                    <p className="mt-1 break-words text-xs">{item.message}</p>
                    {item.status !== 'notice' && <p className="mt-1 text-xs font-semibold">{states[item.status]}</p>}
                    {item.dismissedAt && <p className="mt-1 text-xs">Приховано зі списку вхідних</p>}
                    <time dateTime={item.createdAt} className="mt-1 block text-xs text-slate-500 dark:text-slate-400">{kyivDate.format(new Date(item.createdAt))}</time>
                    <div className="mt-2 flex flex-wrap gap-2">
                        {item.archiveHref && <Link href={item.archiveHref} onClick={() => setOpen(false)}
                            className="inline-flex min-h-11 items-center rounded px-2 text-sm font-medium text-brand-blue underline">
                            Відкрити архів
                        </Link>}
                        {item.status === 'pending' && <>
                            <Button size="sm" type="button" className="min-h-11" disabled={busy} onClick={() => void act(item, 'accept')}>
                                <Check size={16} aria-hidden="true" /> Прийняти
                            </Button>
                            <Button size="sm" type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void act(item, 'reject')}>
                                Відхилити
                            </Button>
                        </>}
                        {view === 'inbox' && !item.read && <Button size="sm" type="button" variant="outline"
                            className="min-h-11" disabled={busy} onClick={() => void act(item, 'read')}>Позначити прочитаним</Button>}
                    </div>
                </article>
            ))}
            {!loading && (page > 1 || inbox.hasMore) && <div className="flex flex-wrap items-center justify-between gap-2">
                <Button size="sm" type="button" variant="outline" disabled={busy || page === 1}
                    onClick={() => { ++latest.current; setLoading(true); setPage(page - 1); }}>Назад</Button>
                <span className="text-xs">Сторінка {page}</span>
                <Button size="sm" type="button" variant="outline" disabled={busy || !inbox.hasMore}
                    onClick={() => { ++latest.current; setLoading(true); setPage(page + 1); }}>Далі</Button>
            </div>}
        </div>
    </>;

    return <div className={mobileSheet ? 'min-w-0' : 'relative'} ref={wrapper}>
        <button type="button" ref={trigger} aria-label={inbox.unreadCount > 0 ? `Сповіщення: непрочитаних ${inbox.unreadCount}` : 'Сповіщення'}
            aria-haspopup="dialog" aria-expanded={open} onClick={() => { if (!open && !busyRef.current) void refresh(); setOpen(!open); }}
            className={mobileSheet ? mobileStyles.control : 'relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-2 text-slate-500 hover:bg-slate-100 focus-visible:outline-2 dark:text-slate-400 dark:hover:bg-slate-800'}>
            <Bell size={20} aria-hidden="true" />
            {inbox.unreadCount > 0 && <span aria-hidden="true" className={mobileSheet ? mobileStyles.noticeDot : 'absolute end-1 top-1 size-2 rounded-full bg-red-500'} />}
        </button>
        {mobileSheet
            ? <MobileWorkspaceSheet open={open} onClose={() => setOpen(false)} title="Сповіщення">{listing}</MobileWorkspaceSheet>
            : open && <section role="dialog" aria-label="Сповіщення"
                className="absolute end-0 z-[100] mt-2 max-h-[70vh] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg dark:border-slate-800 dark:bg-slate-900">
                <h2 className="p-3 text-sm font-semibold">Сповіщення</h2>
                {listing}
            </section>}
    </div>;
}
