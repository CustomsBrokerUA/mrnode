'use client';

import { useEffect, useRef } from 'react';

const DISCOVERY_INTERVAL_MS = 60_000;
const IDLE_INTERVAL_MS = 5 * 60_000;
const RETRY_INTERVAL_MS = 10_000;
const BUSY_INTERVAL_MS = 5_000;
const MIN_STEP_INTERVAL_MS = 500;
const DISCOVERY_TIMEOUT_MS = 15_000;
const STEP_TIMEOUT_MS = 120_000;
const REFRESH_INTERVAL_MS = 15_000;
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const statuses = ['idle', 'syncing', 'waiting', 'paused', 'blocked', 'up-to-date'] as const;

type Snapshot = {
    enabled: boolean;
    status?: typeof statuses[number];
    lastCompletedAt?: string | null;
    pendingDetails?: number;
    nextCheckNotBefore?: string | null;
    globalNextRequestAt?: string | null;
};
type Entry = { dueAt: number; completion?: number; pending?: number };

function parseSnapshot(value: unknown): Snapshot | null {
    if (!value || typeof value !== 'object') return null;
    const s = value as Partial<Snapshot>;
    if (s.enabled === false) return { enabled: false };
    return s.enabled === true && typeof s.status === 'string'
        && statuses.some(status => status === s.status) ? s as Snapshot : null;
}
function time(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

/** One foreground driver for the account; each POST retains the exact-company server authorization and global request gate. */
export default function AccountOnlineSync({ onDataReady }: { onDataReady: () => void }) {
    const callback = useRef(onDataReady);
    useEffect(() => { callback.current = onDataReady; }, [onDataReady]);

    useEffect(() => {
        let active = true;
        let stopped = false;
        let generation = 0;
        let request: AbortController | undefined;
        let timer: number | undefined;
        let discoverAt = 0;
        let globalAt = 0;
        let nextStepAt = 0;
        let dirty = false;
        let notifyAt = 0;
        let lastServed: string | undefined;
        let entries = new Map<string, Entry>();

        const visible = () => active && !stopped && document.visibilityState === 'visible' && navigator.onLine !== false;
        function clearTimer() {
            if (timer !== undefined) window.clearTimeout(timer);
            timer = undefined;
        }
        function schedule() {
            clearTimer();
            if (!visible() || request) return;
            const now = Date.now();
            const earliest = entries.size ? Math.min(...Array.from(entries.values(), entry => entry.dueAt)) : Infinity;
            const due = Math.min(discoverAt, Math.max(earliest, globalAt, nextStepAt), dirty ? notifyAt : Infinity);
            if (!Number.isFinite(due)) return;
            timer = window.setTimeout(() => { timer = undefined; void drive(); }, Math.max(0, due - now));
        }
        function notify() {
            if (!dirty || !visible() || Date.now() < notifyAt) return;
            dirty = false;
            notifyAt = Date.now() + REFRESH_INTERVAL_MS;
            // A screen refresh is not a prerequisite for the next provider step.
            try { callback.current(); } catch { /* Keep the transport driver alive. */ }
        }
        function stop() {
            stopped = true;
            entries.clear();
            clearTimer();
        }
        function choose(now: number) {
            const ids = Array.from(entries.keys());
            const offset = lastServed === undefined ? 0 : (ids.indexOf(lastServed) + 1) % (ids.length || 1);
            for (let i = 0; i < ids.length; i++) {
                const id = ids[(offset + i) % ids.length];
                if (entries.get(id)!.dueAt <= now) return id;
            }
            return undefined;
        }

        async function drive() {
            if (!visible() || request) return;
            notify();
            if (!visible()) return;
            const started = Date.now();
            const discovering = started >= discoverAt;
            const companyId = discovering || started < Math.max(globalAt, nextStepAt) ? undefined : choose(started);
            if (!discovering && !companyId) { schedule(); return; }
            if (companyId) lastServed = companyId;
            const controller = new AbortController();
            request = controller;
            const ownGeneration = generation;
            const isCurrent = () => visible() && generation === ownGeneration && request === controller;
            const timeout = window.setTimeout(() => controller.abort(), discovering ? DISCOVERY_TIMEOUT_MS : STEP_TIMEOUT_MS);
            try {
                const endpoint = discovering ? '/api/background-sync/companies' :
                    '/api/background-sync?companyId=' + encodeURIComponent(companyId!);
                const response = await fetch(endpoint, {
                    method: discovering ? 'GET' : 'POST',
                    cache: 'no-store',
                    credentials: 'same-origin',
                    signal: controller.signal,
                });
                if (!isCurrent()) return;
                if (controller.signal.aborted) throw new Error('request timed out');
                if (response.status === 401) { stop(); return; }
                if (response.status === 403) {
                    if (discovering) stop();
                    else entries.delete(companyId!);
                    return;
                }
                if (!response.ok) throw new Error('sync response unavailable');
                const value: unknown = await response.json();
                if (!isCurrent()) return;
                if (controller.signal.aborted) throw new Error('request timed out');
                const now = Date.now();
                if (discovering) {
                    if (!value || typeof value !== 'object') throw new Error('invalid company list');
                    const list = value as {enabled?:unknown;companyIds?:unknown};
                    if (list.enabled === false) { stop(); return; }
                    if (list.enabled !== true || !Array.isArray(list.companyIds)
                        || !list.companyIds.every(id => typeof id === 'string' && ID.test(id))) {
                        throw new Error('invalid company list');
                    }
                    const next = new Map<string, Entry>();
                    for (const id of new Set(list.companyIds as string[])) {
                        next.set(id, entries.get(id) ?? { dueAt: now });
                    }
                    entries = next;
                    discoverAt = now + DISCOVERY_INTERVAL_MS;
                    return;
                }
                const snapshot = parseSnapshot(value);
                if (!snapshot) throw new Error('invalid sync status');
                if (!snapshot.enabled) { entries.delete(companyId!); return; }
                const entry = entries.get(companyId!);
                if (!entry) return;
                const completed = time(snapshot.lastCompletedAt);
                const pending = Number.isSafeInteger(snapshot.pendingDetails) && snapshot.pendingDetails! >= 0
                    ? snapshot.pendingDetails : undefined;
                const progressed = (completed !== null && (entry.completion === undefined || completed > entry.completion))
                    || (pending !== undefined && entry.pending !== undefined && pending < entry.pending);
                if (completed !== null) entry.completion = completed;
                if (pending !== undefined) entry.pending = pending;
                if (progressed) {
                    dirty = true;
                    notify();
                }
                // The server owns the provider-wide budget. A timestamp can only delay our work, never relax it.
                const globalDue = time(snapshot.globalNextRequestAt);
                if (globalDue !== null) globalAt = Math.max(globalAt, globalDue);
                const individualDue = time(snapshot.nextCheckNotBefore);
                if (snapshot.status === 'waiting' || snapshot.status === 'syncing') {
                    entry.dueAt = Math.max(now + (progressed ? MIN_STEP_INTERVAL_MS : BUSY_INTERVAL_MS), individualDue ?? now);
                } else {
                    // Idle, completed, paused or blocked gets a sparse health check; never spin on errors.
                    entry.dueAt = Math.max(now + IDLE_INTERVAL_MS, individualDue ?? now);
                }
            } catch {
                if (!isCurrent()) return;
                if (discovering) {
                    // A failed account membership refresh never authorizes stale companies.
                    entries.clear();
                    discoverAt = Date.now() + RETRY_INTERVAL_MS;
                } else {
                    const entry = entries.get(companyId!);
                    if (entry) entry.dueAt = Date.now() + RETRY_INTERVAL_MS;
                }
            } finally {
                window.clearTimeout(timeout);
                if (request === controller) request = undefined;
                if (!discovering) nextStepAt = Date.now() + MIN_STEP_INTERVAL_MS;
                schedule();
            }
        }

        function reconcile() {
            generation++;
            clearTimer();
            // A request already in flight must finish/abort before any new company can be attempted.
            request?.abort();
            if (visible()) {
                discoverAt = 0;
                schedule();
            }
        }
        document.addEventListener('visibilitychange', reconcile);
        window.addEventListener('online', reconcile);
        window.addEventListener('offline', reconcile);
        schedule();
        return () => {
            active = false;
            generation++;
            clearTimer();
            request?.abort();
            document.removeEventListener('visibilitychange', reconcile);
            window.removeEventListener('online', reconcile);
            window.removeEventListener('offline', reconcile);
        };
    }, []);
    return null;
}
