'use client';

import { useActionState } from 'react';
import { adminSetBackgroundSyncPaused } from '@/actions/admin-sync-pause';
import { Button } from '@/components/ui';

export function SyncPauseControl({ companyId, paused }: { companyId: string; paused: boolean }) {
    const [error, submit, pending] = useActionState(async () => {
        try {
            const result = await adminSetBackgroundSyncPaused(companyId, !paused);
            return 'error' in result ? result.error : '';
        } catch {
            return 'Не вдалося підтвердити зміну. Оновіть сторінку та звірте стан.';
        }
    }, '');

    return <details className="mt-3 text-sm">
        <summary className="cursor-pointer underline focus-visible:outline">{paused ? 'Відновити автосинхронізацію' : 'Призупинити автосинхронізацію'}</summary>
        <p className="mt-2 max-w-prose">{paused
            ? 'Автосинхронізація продовжиться зі збереженого місця. Це не скасовує помилки доступу до митниці й не обходить час повторної спроби.'
            : 'Нові фонові завдання не запускатимуться. Уже почате може завершитися. Архів, доступи, черга та окреме відновлення видалених декларацій не змінюються.'}</p>
        <form className="mt-2" action={submit}>
            <Button type="submit" disabled={pending}>{pending ? 'Зберігаємо…' : paused ? 'Підтвердити відновлення' : 'Підтвердити паузу'}</Button>
            {error && <p role="alert" className="mt-2 text-red-700 dark:text-red-300">{error}</p>}
        </form>
    </details>;
}
