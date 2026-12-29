'use client';

import { useEffect, useState } from 'react';
import { archiveCompanyHref } from '@/lib/archive-company-link';
import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import { BACKGROUND_SYNC_UPDATED_EVENT } from '@/components/background-sync-indicator';
import styles from './sync-register.module.css';

import {
    isBackgroundSyncAttemptKind, isBackgroundSyncAttemptResult, syncAttemptCopy,
    type BackgroundSyncAttemptKind, type BackgroundSyncAttemptResult,
} from '@/lib/background-sync-diagnostics';

const statusCopy = {
    idle: 'Перша фонова перевірка ще не завершилася.',
    syncing: 'Завантажуємо декларації у фоні.',
    paused: 'Автосинхронізацію призупинив адміністратор. Архів залишається доступним.',
    waiting: 'Очікуємо наступної автоматичної перевірки.',
    blocked: 'Синхронізацію призупинено. Перевірте налаштування доступу до митниці.',
    'up-to-date': 'За останньою перевіркою дані актуальні.',
} as const;

type Activity = {
    fromDay: string;
    toDay: string;
    checkedAt: string;
    received: number;
    added: number;
    updated: number;
    skippedDeleted: number;
};

type Snapshot = {
    status: keyof typeof statusCopy;
    lastSuccessfulCheckAt?: string;
    lastAttempt?: { at: string; kind: BackgroundSyncAttemptKind; result: BackgroundSyncAttemptResult };
    nextCheckNotBefore?: string;
    failedDetails?: number;
    refreshRetryDays?: number;
    pendingDays?: number;
    pendingDetails?: number;
    activity: Activity[];
};

type Gate = { mode: 'checking' | 'unavailable' | 'manual' }
    | { mode: 'automatic'; stale: boolean; snapshot: Snapshot };

const syncTime = new Intl.DateTimeFormat('uk-UA', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv',
});
const syncDay = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'short', timeZone: 'UTC' });
const number = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const timestamp = (value: unknown): value is string =>
    typeof value === 'string' && Number.isFinite(Date.parse(value));
const day = (value: unknown): value is string => timestamp(value) && /^\d{4}-\d{2}-\d{2}$/.test(value);

function parseActivity(value: unknown): Activity | null {
    if (!value || typeof value !== 'object') return null;
    const { fromDay, toDay, checkedAt, received, added, updated, skippedDeleted } = value as Record<string, unknown>;
    return day(fromDay) && day(toDay) && fromDay <= toDay && timestamp(checkedAt)
        && number(received) && number(added) && number(updated) && number(skippedDeleted)
        ? { fromDay, toDay, checkedAt, received, added, updated, skippedDeleted }
        : null;
}

function parseGate(value: unknown): Gate | null {
    if (!value || typeof value !== 'object') return null;
    const { enabled, status, lastSuccessfulCheckAt, lastAttempt, nextCheckNotBefore, pendingDays, pendingDetails, failedDetails, refreshRetryDays, activity } = value as Record<string, unknown>;
    const attempt = lastAttempt && typeof lastAttempt === 'object' ? lastAttempt as Record<string, unknown> : null;
    if (enabled === false) return { mode: 'manual' };
    if (enabled !== true || typeof status !== 'string' || !Object.hasOwn(statusCopy, status)) return null;
    return {
        mode: 'automatic', stale: false, snapshot: {
            status: status as Snapshot['status'],
            lastSuccessfulCheckAt: timestamp(lastSuccessfulCheckAt) ? lastSuccessfulCheckAt : undefined,
            lastAttempt: attempt && timestamp(attempt.at) && isBackgroundSyncAttemptKind(attempt.kind)
                && isBackgroundSyncAttemptResult(attempt.result)
                ? { at: attempt.at, kind: attempt.kind, result: attempt.result } : undefined,
            nextCheckNotBefore: timestamp(nextCheckNotBefore) ? nextCheckNotBefore : undefined,
            failedDetails: number(failedDetails) ? failedDetails : undefined,
            refreshRetryDays: number(refreshRetryDays) ? refreshRetryDays : undefined,
            pendingDays: number(pendingDays) ? pendingDays : undefined,
            pendingDetails: number(pendingDetails) ? pendingDetails : undefined,
            activity: Array.isArray(activity) ? activity.slice(0, 30).map(parseActivity).filter((entry) => entry !== null) : [],
        },
    };
}

const checking: Gate = { mode: 'checking' };

export function useSyncSummary(companyId = '', enabled = true, permitSelectedManual = false) {
    const [result, setResult] = useState<{ companyId: string; gate: Gate }>({ companyId, gate: checking });

    useEffect(() => {
        if (!enabled) return;
        const endpoint = companyId ? `/api/background-sync?companyId=${encodeURIComponent(companyId)}` : '/api/background-sync';
        const setGate = (next: Gate) => setResult({ companyId, gate: next });
        setGate(checking);
        let active = true;
        let switching = false;
        let pending: AbortController | undefined;
        let timeout: number | undefined;

        function cancel() {
            if (timeout !== undefined) window.clearTimeout(timeout);
            pending?.abort();
            pending = undefined;
        }

        function markUnavailable() {
            setResult((previous) => ({ companyId,
                gate: !companyId && previous.companyId === companyId && previous.gate.mode === 'automatic'
                    ? { ...previous.gate, stale: true } : { mode: 'unavailable' },
            }));
        }

        async function refresh() {
            if (!active || switching || pending || document.visibilityState === 'hidden' || navigator.onLine === false) return;
            const request = new AbortController();
            pending = request;
            const current = () => active && !switching && pending === request;
            timeout = window.setTimeout(() => {
                if (current()) markUnavailable();
                cancel();
            }, 8_000);
            try {
                const response = await fetch(endpoint, {
                    cache: 'no-store', credentials: 'same-origin', signal: request.signal,
                });
                const next = response.ok ? parseGate(await response.json()) : null;
                if (current()) {
                    if (response.status === 401 || response.status === 403 || (companyId && !permitSelectedManual && next?.mode === 'manual')) setGate({ mode: 'unavailable' });
                    else if (next) setGate(next);
                    else markUnavailable();
                }
            } catch {
                if (current()) markUnavailable();
            } finally {
                if (current()) {
                    if (timeout !== undefined) window.clearTimeout(timeout);
                    pending = undefined;
                }
            }
        }

        function startSwitch() {
            switching = true;
            cancel();
            setGate({ mode: 'checking' });
        }
        function endSwitch() {
            switching = false;
            if (!navigator.onLine) markUnavailable();
            else void refresh();
        }
        function offline() {
            cancel();
            if (!switching) markUnavailable();
        }

        if (navigator.onLine) void refresh();
        else offline();

        const interval = window.setInterval(refresh, 30_000);
        if (!companyId) {
            window.addEventListener('companySwitchStart', startSwitch);
            window.addEventListener('companySwitchEnd', endSwitch);
        }
        window.addEventListener('online', refresh);
        window.addEventListener('offline', offline);
        window.addEventListener(BACKGROUND_SYNC_UPDATED_EVENT, refresh);
        document.addEventListener('visibilitychange', refresh);
        return () => {
            active = false;
            cancel();
            window.clearInterval(interval);
            window.removeEventListener('companySwitchStart', startSwitch);
            window.removeEventListener('companySwitchEnd', endSwitch);
            window.removeEventListener('online', refresh);
            window.removeEventListener('offline', offline);
            window.removeEventListener(BACKGROUND_SYNC_UPDATED_EVENT, refresh);
            document.removeEventListener('visibilitychange', refresh);
        };
    }, [companyId, enabled, permitSelectedManual]);
    return enabled && result.companyId === companyId ? result.gate : checking;
}

export function SyncHeading({ scoped = false, companyId, modern = false }: { scoped?: boolean; companyId?: string; modern?: boolean }) {
    return (
        <div className={modern ? styles.heading : "flex flex-wrap items-start justify-between gap-3"}>
            <div>
                {modern && <p className={styles.kicker}>Робочий реєстр</p>}
                <h1 className={modern ? styles.title : "text-2xl font-bold text-slate-900 dark:text-slate-100"}>Синхронізація</h1>
                {modern && <p className={styles.description}>Стан фонових перевірок і черги декларацій за компанією</p>}
            </div>
            {(!scoped || companyId) && <Link href={companyId ? archiveCompanyHref([companyId]) : "/dashboard/archive"} className={modern ? styles.archiveLink : "text-sm text-brand-blue underline underline-offset-4 dark:text-slate-200"}>
                Відкрити архів декларацій
            </Link>}
        </div>
    );
}

export function SyncUnavailable({ loading, scoped = false, modern = false, showHeading = true }: { loading: boolean; scoped?: boolean; modern?: boolean; showHeading?: boolean }) {
    return (
        <div className="space-y-4">
            {showHeading && <SyncHeading scoped={scoped} modern={modern} />}
            <p role="status" className={modern ? styles.status : "text-slate-500"} data-tone={modern && !loading ? 'stale' : undefined}>{loading ? 'Перевіряємо стан синхронізації…'
                : scoped ? 'Стан синхронізації вибраної компанії недоступний. Можна вибрати іншу.'
                : 'Стан синхронізації поки недоступний. Спробуємо перевірити його автоматично.'}</p>
        </div>
    );
}

export function AutomaticSyncDashboard({ snapshot, stale, companyId, modern = false, showHeading = true }: { snapshot: Snapshot; stale: boolean; companyId?: string; modern?: boolean; showHeading?: boolean }) {
    return (
        <>
            {showHeading && <SyncHeading scoped={!!companyId} companyId={companyId} modern={modern} />}
            <Card className={modern ? styles.surface : undefined} role={modern ? "region" : undefined} aria-label={modern ? "Стан вибраної компанії" : undefined}>
                <CardHeader className={modern ? styles.surfaceHeader : undefined}><CardTitle>Стан синхронізації</CardTitle></CardHeader>
                <CardContent className="space-y-4">
                    <p role="status" className={modern ? styles.status : undefined} data-tone={modern ? (stale ? 'stale' : snapshot.status) : undefined}>{stale ? 'Не вдалося перевірити поточний стан. Показуємо останні доступні дані.'
                        : statusCopy[snapshot.status]}</p>
                    {snapshot.status === 'blocked' && !stale && (
                        <Link href={companyId ? `/dashboard/settings?section=company&company=${encodeURIComponent(companyId)}` : "/dashboard/settings?section=company"} className={modern ? styles.settingsLink : "underline underline-offset-4"}>Відкрити налаштування</Link>
                    )}
                    <dl className={modern ? styles.metrics : "grid gap-4 sm:grid-cols-3"}>
                        <div>
                            <dt className="text-sm text-slate-500">Остання успішна перевірка (Київ)</dt>
                            <dd className="font-medium">{snapshot.lastSuccessfulCheckAt ? syncTime.format(new Date(snapshot.lastSuccessfulCheckAt)) : 'Ще немає'}</dd>
                        </div>
                        {snapshot.pendingDays !== undefined && <div>
                            <dt className="text-sm text-slate-500">Днів залишилося перевірити</dt>
                            <dd className="font-medium">{snapshot.pendingDays}</dd>
                        </div>}
                        {snapshot.pendingDetails !== undefined && <div>
                            <dt className="text-sm text-slate-500">Декларацій у черзі на деталі</dt>
                            <dd className="font-medium">{snapshot.pendingDetails}</dd>
                        </div>}
                    </dl>
                    <dl className={modern ? styles.attempts : "grid gap-4 sm:grid-cols-2"}>
                        <div>
                            <dt className="text-sm text-slate-500">Остання спроба (Київ)</dt>
                            <dd>{snapshot.lastAttempt ? <>
                                <time className="font-medium" dateTime={snapshot.lastAttempt.at}>
                                    {syncTime.format(new Date(snapshot.lastAttempt.at))}
                                </time>
                                <span className="block">{snapshot.lastAttempt.kind === 'list' ? 'Перевірка списку МД' : 'Завантаження деталей'}</span>
                                <span className="block">{syncAttemptCopy[snapshot.lastAttempt.result]}</span>
                            </> : 'Ще не зафіксовано'}</dd>
                        </div>
                        {!stale && snapshot.nextCheckNotBefore && <div>
                            <dt className="text-sm text-slate-500">Наступна фонова перевірка не раніше (Київ)</dt>
                            <dd><time className="font-medium" dateTime={snapshot.nextCheckNotBefore}>
                                {syncTime.format(new Date(snapshot.nextCheckNotBefore))}
                            </time></dd>
                        </div>}
                    </dl>
                    {(snapshot.refreshRetryDays ?? 0) > 0 && (
                        <p className="text-sm text-slate-500">Днів, що чекають повторної перевірки: {snapshot.refreshRetryDays}.</p>
                    )}
                    {(snapshot.failedDetails ?? 0) > 0 && (
                        <p className="text-sm text-slate-500">Декларацій, деталі яких не вдалося завантажити: {snapshot.failedDetails}.</p>
                    )}
                </CardContent>
            </Card>
            <Card className={modern ? styles.surface : undefined}>
                <CardHeader className={modern ? styles.surfaceHeader : undefined}><CardTitle>Журнал фонових перевірок</CardTitle></CardHeader>
                <CardContent>
                    {snapshot.activity.length === 0 ? <p className="text-slate-500">Поки немає записів про фонові перевірки.</p>
                        : <ol className={modern ? styles.journal : "divide-y divide-slate-200 dark:divide-slate-700"}>
                            {snapshot.activity.map((entry, index) => {
                                const from = syncDay.format(new Date(entry.fromDay));
                                const date = from === syncDay.format(new Date(entry.toDay)) ? from : `${from} – ${syncDay.format(new Date(entry.toDay))}`;
                                return (
                                    <li key={`${entry.checkedAt}-${index}`} className={modern ? undefined : "space-y-2 py-3"}>
                                        <p className="font-medium">Перевірений період: {date}</p>
                                        <p className="text-sm text-slate-500">Час перевірки (Київ): <time dateTime={entry.checkedAt}>{syncTime.format(new Date(entry.checkedAt))}</time></p>
                                        <p className="text-sm">Отримано: {entry.received} · Додано: {entry.added} · Оновлено: {entry.updated} · Пропущено видалені: {entry.skippedDeleted}</p>
                                    </li>
                                );
                            })}
                        </ol>}
                </CardContent>
            </Card>
        </>
    );
}
