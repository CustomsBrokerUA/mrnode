'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getInviteMailBanner } from '@/app/dashboard/admin/mail-check/actions';
import { MAIL_MONITOR_URL, type InviteMailBannerNotice } from '@/lib/invitation-mail-banner';

export function AdminInviteMailBanner({ initial, activeOnly = false }: { initial: InviteMailBannerNotice | null; activeOnly?: boolean }) {
    const [notice, setNotice] = useState(initial);
    useEffect(() => setNotice(initial), [initial]);
    useEffect(() => {
        let cancelled = false;
        const check = async () => {
            if (document.visibilityState !== 'visible') return;
            try {
                const next = await getInviteMailBanner();
                if (!cancelled) setNotice(next);
            } catch {
                // Retain the last known warning until a fresh server read succeeds.
            }
        };
        const timer = activeOnly ? undefined : window.setInterval(check, 60_000);
        if(activeOnly) window.addEventListener('mrnode-mail-activity-complete',check);
        else window.addEventListener('focus', check);
        return () => {
            cancelled = true;
            if(timer!==undefined)window.clearInterval(timer);
            window.removeEventListener('mrnode-mail-activity-complete',check);
            window.removeEventListener('focus', check);
        };
    }, [activeOnly]);
    if (!notice) return null;
    const color = notice.level === 'alert'
        ? 'border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950 dark:text-red-100'
        : 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100';
    return <aside aria-label="Стан пошти MRNode" role={notice.level === 'alert' ? 'alert' : 'status'}
        className={`mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3 text-sm ${color}`}>
        <p><strong>Пошта MRNode.</strong> {notice.text}</p>
        <Link href={MAIL_MONITOR_URL} className="font-semibold underline underline-offset-4">Перевірка доставки</Link>
    </aside>;
}
