'use client';

import { useEffect, useRef, useState } from 'react';

export const BACKGROUND_SYNC_UPDATED_EVENT = 'mrnode:background-sync-updated';

const PRESENCE_INTERVAL_MS = 5 * 60 * 1000;
const PROGRESS_INTERVAL_MS = 10 * 1000;
const WAKE_COALESCE_MS = 1_000;
const REQUEST_TIMEOUT_MS = 15_000;
// Customs' single list request can take up to 90 seconds. Await its checkpoint.
const ONLINE_POST_TIMEOUT_MS = 120_000;
const DATA_REFRESH_INTERVAL_MS = 60_000;

type SyncSnapshot = {
    enabled: boolean;
    status: 'idle' | 'syncing' | 'waiting' | 'paused' | 'blocked' | 'up-to-date';
    lastCompletedAt?: string | null;
    pendingDays?: number;
    pendingDetails?: number;
    nextCheckNotBefore?: string | null;
    onlineDriver?: boolean;
};

type Props = {
    onDataReady: () => void;
    companyId?: string;
    companyName?: string;
    hideStatus?: boolean;
    onlineOnly?: boolean;
    /** Account-wide foreground driver owns all POSTs; this view only displays status. */
    observeOnly?: boolean;
    onDisabled?: () => void;
};

const statusText: Record<SyncSnapshot['status'], string> = {
    idle: 'Синхронізація ще не запускалася.',
    syncing: 'Завантажуємо декларації у фоні.',
    paused: 'Автосинхронізацію призупинено. Архів доступний.',
    waiting: 'Довантажимо дані автоматично.',
    blocked: 'Не вдалося оновити дані. Перевірте доступ до митниці в налаштуваннях.',
    'up-to-date': 'За останньою перевіркою дані актуальні.',
};

function isSnapshot(value: unknown): value is SyncSnapshot {
    if (!value || typeof value !== 'object') return false;
    const { enabled, status } = value as Partial<SyncSnapshot>;
    if (enabled === false) return true;
    return enabled === true && typeof status === 'string' && Object.hasOwn(statusText, status);
}

function formatTime(value?: string | null): string | null {
    if (!value) return null;
    const time = new Date(value);
    if (!Number.isFinite(time.getTime())) return null;
    const now = new Date();
    const isToday = time.getDate() === now.getDate() && time.getMonth() === now.getMonth()
        && time.getFullYear() === now.getFullYear();
    return new Intl.DateTimeFormat('uk-UA', {
        ...(isToday ? {} : { day: 'numeric', month: 'short' }),
        hour: '2-digit',
        minute: '2-digit',
    }).format(time);
}

export default function BackgroundSyncIndicator(props: Props) {
    return <SyncIndicator key={props.companyId ?? 'legacy'} {...props} />;
}

function SyncIndicator({ onDataReady, onDisabled, companyId, companyName, hideStatus, onlineOnly = false, observeOnly = false }: Props) {
    const [snapshot, setSnapshot] = useState<SyncSnapshot | null>(null);
    const [unreachable, setUnreachable] = useState(false);
    const callbacks = useRef({ onDataReady, onDisabled });

    useEffect(() => {
        callbacks.current = { onDataReady, onDisabled };
    }, [onDataReady, onDisabled]);

    useEffect(() => {
        const endpoint = companyId ? `/api/background-sync?companyId=${encodeURIComponent(companyId)}` : '/api/background-sync';
        let active = true;
        let quiet = false;
        let current: SyncSnapshot | null = null;
        let inFlight: AbortController | null = null;
        let queuedPresence = false;
        let companySwitching = false;
        let generation = 0;
        let lastPostAt = -Infinity;
        let checked = false;
        let lastCompletion: number | null = null;
        let observedFrom = Date.now();
        let lastRefreshAt = -Infinity;
        let refreshDue = false;
        let refreshTimer: number | undefined;

        function canRequest() {
            return active && !quiet && !companySwitching && document.visibilityState === 'visible' && navigator.onLine !== false;
        }

        function setCurrent(next: SyncSnapshot | null) {
            current = next;
            setSnapshot(next);
        }

        function flushDataRefresh() {
            if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
            refreshTimer = undefined;
            if (!refreshDue || !canRequest()) return;
            const delay = DATA_REFRESH_INTERVAL_MS - (Date.now() - lastRefreshAt);
            if (delay > 0) {
                refreshTimer = window.setTimeout(flushDataRefresh, delay);
                return;
            }
            refreshDue = false;
            lastRefreshAt = Date.now();
            callbacks.current.onDataReady();
        }

        async function request(method: 'GET' | 'POST', force = false) {
            if (!canRequest() || (observeOnly && method === 'POST') || (method === 'POST' && !force && Date.now() - lastPostAt < WAKE_COALESCE_MS)) return;
            if (inFlight) {
                if (method === 'POST' && !onlineOnly) queuedPresence = true;
                return;
            }

            if (method === 'POST') lastPostAt = Date.now();
            const controller = new AbortController();
            const requestGeneration = generation;
            inFlight = controller;
            const timeout = window.setTimeout(() => controller.abort(), onlineOnly && method === 'POST' ? ONLINE_POST_TIMEOUT_MS : REQUEST_TIMEOUT_MS);
            const isCurrent = () => active && generation === requestGeneration && !companySwitching;
            try {
                const response = await fetch(endpoint, {
                    method,
                    cache: 'no-store',
                    credentials: 'same-origin',
                    signal: controller.signal,
                });
                if (!isCurrent()) return;
                if (response.status === 401 || (companyId && response.status === 403)) {
                    quiet = true;
                    setCurrent(null);
                    setUnreachable(false);
                    return;
                }
                if (!response.ok) {
                    if (current) setUnreachable(true);
                    return;
                }
                const next: unknown = await response.json();
                if (!isCurrent()) return;
                if (!isSnapshot(next)) {
                    if (current) setUnreachable(true);
                    return;
                }
                setUnreachable(false);
                if (!next.enabled) {
                    quiet = true;
                    setCurrent(null);
                    callbacks.current.onDisabled?.();
                    return;
                }

                const timestamp = next.lastCompletedAt ? Date.parse(next.lastCompletedAt) : NaN;
                const newCompletion = Number.isFinite(timestamp) && (lastCompletion === null || timestamp > lastCompletion);
                const becameReady = checked && current?.status !== 'up-to-date' && next.status === 'up-to-date';
                if (newCompletion) lastCompletion = timestamp;
                setCurrent(next);
                if (!observeOnly && ((newCompletion && (checked || timestamp >= observedFrom)) || becameReady)) {
                    refreshDue = true;
                    flushDataRefresh();
                }
                checked = true;
            } catch {
                if (isCurrent() && current) setUnreachable(true);
            } finally {
                window.clearTimeout(timeout);
                if (inFlight === controller) inFlight = null;
                if (queuedPresence) {
                    queuedPresence = false;
                    void request('POST', true);
                }
            }
        }

        const presence = () => { void request(observeOnly ? 'GET' : 'POST'); };
        const accountUpdated = () => { if (observeOnly) void request('GET'); };
        const handleVisibility = () => {
            lastPostAt = -Infinity;
            if (onlineOnly && document.visibilityState !== 'visible') inFlight?.abort();
            presence();
            flushDataRefresh();
        };
        const handleOnline = () => {
            presence();
            flushDataRefresh();
        };
        const handleOffline = () => {
            lastPostAt = -Infinity;
            if (onlineOnly) inFlight?.abort();
        };
        const handleSwitchStart = () => {
            companySwitching = true;
            generation++;
            queuedPresence = false;
            lastPostAt = -Infinity;
            checked = false;
            lastCompletion = null;
            observedFrom = Date.now();
            lastRefreshAt = -Infinity;
            refreshDue = false;
            if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
            refreshTimer = undefined;
            setCurrent(null);
            setUnreachable(false);
        };
        const handleSwitchEnd = () => {
            companySwitching = false;
            presence();
        };

        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('online', handleOnline);
        window.addEventListener('offline', handleOffline);
        if (observeOnly) window.addEventListener(BACKGROUND_SYNC_UPDATED_EVENT, accountUpdated);
        if (!companyId) {
            window.addEventListener('companySwitchStart', handleSwitchStart);
            window.addEventListener('companySwitchEnd', handleSwitchEnd);
        }
        const heartbeat = window.setInterval(presence, PRESENCE_INTERVAL_MS);
        const progress = window.setInterval(() => {
            if (observeOnly) {
                if (current?.status === 'waiting' || current?.status === 'syncing') void request('GET');
            } else if (onlineOnly) {
                // A visible tab drives a single scoped step; wait until the
                // next provider budget permits it. No parallel or hidden POSTs.
                const due = current?.nextCheckNotBefore ? Date.parse(current.nextCheckNotBefore) : NaN;
                if (current?.onlineDriver !== false && (!current || current.status === 'syncing' || current.status === 'waiting')
                    && (!Number.isFinite(due) || due <= Date.now())) void request('POST');
            } else if (current?.status === 'syncing' || current?.status === 'waiting') void request('GET');
        }, PROGRESS_INTERVAL_MS);
        presence();
        return () => {
            active = false;
            inFlight?.abort();
            document.removeEventListener('visibilitychange', handleVisibility);
            window.removeEventListener('online', handleOnline);
            window.removeEventListener('offline', handleOffline);
            window.removeEventListener(BACKGROUND_SYNC_UPDATED_EVENT, accountUpdated);
            window.removeEventListener('companySwitchStart', handleSwitchStart);
            window.removeEventListener('companySwitchEnd', handleSwitchEnd);
            window.clearInterval(heartbeat);
            window.clearInterval(progress);
            if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
        };
    }, [companyId, onlineOnly, observeOnly]);

    if (hideStatus || !snapshot?.enabled || snapshot.status === 'idle') return null;

    const lastCheck = formatTime(snapshot.lastCompletedAt);
    const details = [
        Number.isInteger(snapshot.pendingDays) && (snapshot.pendingDays ?? 0) > 0 ? `Днів до перевірки: ${snapshot.pendingDays}.` : null,
        Number.isInteger(snapshot.pendingDetails) && (snapshot.pendingDetails ?? 0) > 0 ? `Декларацій без деталей: ${snapshot.pendingDetails}.` : null,
        lastCheck ? `Останнє успішне оновлення: ${lastCheck}.` : null,
    ].filter(Boolean).join(' ');
    const notice = unreachable ? 'Не вдалося оновити статус синхронізації.'
        : onlineOnly && snapshot.status === 'waiting'
            ? (snapshot.onlineDriver === false ? 'Очікуємо оновлення від власника або учасника.' : 'Довантажимо дані, поки відкрито кабінет.')
            : statusText[snapshot.status];
    const tone = unreachable || snapshot.status === 'blocked'
        ? 'border-amber-200 bg-amber-50 text-amber-900'
        : 'border-slate-200 bg-slate-50 text-slate-700';

    return (
        <div role="status" className={`${companyId ? "rounded-md border break-words" : "border-b"} px-4 py-2 text-xs sm:text-sm ${tone}`}>
            <span className="font-medium">{companyName && `${companyName}: `}{notice}</span>
            {details && <span className="ml-2">{details}</span>}
        </div>
    );
}
