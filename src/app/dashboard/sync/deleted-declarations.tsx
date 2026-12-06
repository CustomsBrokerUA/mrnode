'use client';

import { useEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import { listDeletedDeclarations, queueDeletedDeclarationRestores } from '@/actions/deleted-declarations';

type Filter = { basis: 'deleted' | 'archive'; from?: string; to?: string };
type Fields = { basis: Filter['basis']; from: string; to: string };
type Item = {
    id: string;
    mrn: string | null;
    deletedAt: string | Date;
    archiveDate?: string | Date | null;
    eligible: boolean;
    restoreState?: 'queued' | 'running' | 'failed' | null;
    restoreMessage?: string | null;
};
type Receipt = { queued: number; alreadyQueued: number };
type RecentRestore = {
    id: string;
    mrn: string | null;
    status: 'queued' | 'running' | 'failed' | 'restored';
    updatedAt: string | Date;
    message?: string | null;
};
const initialFields: Fields = { basis: 'deleted', from: '', to: '' };
const kyivDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit' });
const deletedDate = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Kyiv' });
const archiveDate = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'short', timeZone: 'Europe/Kyiv' });
const stateCopy = { queued: 'У черзі', running: 'Відновлюється', failed: 'Відновлення не вдалося', restored: 'Відновлено в архіві' } as const;
const pending = (item: Item) => item.restoreState === 'queued' || item.restoreState === 'running';

function formatDate(input: string | Date, format: Intl.DateTimeFormat) {
    const value = new Date(input);
    return Number.isFinite(value.getTime()) ? format.format(value) : 'Дата невідома';
}

function fieldsToFilter({ basis, from, to }: Fields): Filter {
    return { basis, ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

function datePreset(days: number) {
    const parts = kyivDate.formatToParts(new Date());
    const read = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const today = new Date(Date.UTC(read('year'), read('month') - 1, read('day')));
    const to = today.toISOString().slice(0, 10);
    today.setUTCDate(today.getUTCDate() - days + 1);
    return { from: today.toISOString().slice(0, 10), to };
}

function DateControl({ id, label, value, onChange }: {
    id: string; label: string; value: string; onChange: (value: string) => void;
}) {
    const input = useRef<HTMLInputElement>(null);
    function openPicker() {
        const element = input.current;
        if (!element) return;
        // Keep the native keyboard/date input available on browsers without showPicker.
        try {
            if (typeof element.showPicker === 'function') {
                element.showPicker();
                return;
            }
        } catch {
            // The native picker may be restricted inside an iframe or webview.
        }
        element.focus();
    }
    return <div className="space-y-1">
        <label htmlFor={id} className="block text-sm font-medium">{label}</label>
        <div className="flex items-center gap-1">
            <input ref={input} id={id} type="date" value={value} onChange={(event) => onChange(event.target.value)}
                className="min-w-0 rounded-lg border border-slate-300 bg-transparent px-2 py-1.5 dark:border-slate-600 dark:[color-scheme:dark]" />
            <Button type="button" variant="outline" size="sm" onClick={openPicker} aria-label={`Відкрити календар: ${label}`}>
                <CalendarDays className="h-4 w-4" aria-hidden="true" />
            </Button>
        </div>
    </div>;
}

export default function DeletedDeclarations() {
    const [fields, setFields] = useState<Fields>(initialFields);
    const [applied, setApplied] = useState<Fields>(initialFields);
    const [items, setItems] = useState<Item[]>([]);
    const [canRestore, setCanRestore] = useState(false);
    const [count, setCount] = useState<{ eligible?: number; total?: number }>({});
    const [cursor, setCursor] = useState<string | null>(null);
    const [selected, setSelected] = useState<Set<string>>(() => new Set());
    const [allMatching, setAllMatching] = useState(false);
    const [busy, setBusy] = useState<'loading' | 'queuing' | null>('loading');
    const [receipt, setReceipt] = useState<Receipt | null>(null);
    const [recent, setRecent] = useState<RecentRestore[]>([]);
    const [error, setError] = useState<string | null>(null);
    const requestRef = useRef(0);
    const locked = useRef<'poll' | 'load' | 'queue' | null>(null);
    const switching = useRef(false);
    const currentFilter = useRef<Filter>(fieldsToFilter(initialFields));
    const pages = useRef(1);
    const monitorUntil = useRef(0);
    const observedPending = useRef(false);
    const dirty = fields.basis !== applied.basis || fields.from !== applied.from || fields.to !== applied.to;

    async function load(filter: Filter, operation: 'reset' | 'more' | 'poll', after?: string) {
        if (locked.current || switching.current) return;
        const quiet = operation === 'poll';
        const request = ++requestRef.current;
        locked.current = quiet ? 'poll' : 'load';
        if (!quiet) {
            setBusy('loading');
            setError(null);
        }
        try {
            const fetched = new Map<string, Item>();
            const pageLimit = quiet ? pages.current : 1;
            let next: string | null = after ?? null;
            let scope = false;
            let found: { eligible?: number; total?: number } = {};
            let activity: RecentRestore[] = [];
            for (let page = 0; page < pageLimit; page++) {
                const previousCursor = next;
                const response = await listDeletedDeclarations(previousCursor ?? undefined, filter);
                if (requestRef.current !== request) return;
                if (!response.success) {
                    throw new Error(response.error || 'Не вдалося завантажити видалені декларації.');
                }
                scope = response.canRestore;
                response.items.forEach((item) => fetched.set(item.id, item));
                if (page === 0) {
                    found = { eligible: response.eligibleCount, total: response.totalCount };
                    activity = response.recentRestores ?? [];
                }
                next = response.nextCursor && response.nextCursor !== previousCursor ? response.nextCursor : null;
                if (!next) break;
            }
            setCanRestore(scope);
            setCount(found);
            setRecent(activity);
            setCursor(next);
            setItems((previous) => {
                if (operation !== 'more') return [...fetched.values()];
                const merged = new Map(previous.map((item) => [item.id, item]));
                fetched.forEach((item, id) => merged.set(id, item));
                return [...merged.values()];
            });
            if (operation === 'more') pages.current++;
            if (operation === 'reset') pages.current = 1;
            if (!scope) setAllMatching(false);
            setSelected((previous) => {
                if (!scope || operation === 'reset') return new Set();
                return new Set([...previous].filter((id) => {
                    const item = fetched.get(id);
                    return item ? item.eligible && !pending(item) : operation === 'more';
                }));
            });
            const active = [...fetched.values()].some(pending) || activity.some((row) => row.status === 'queued' || row.status === 'running');
            if (quiet || operation === 'reset') observedPending.current = active;
            else if (active) observedPending.current = true;
            if (observedPending.current) monitorUntil.current = 0;
        } catch (failure) {
            if (requestRef.current === request && !quiet) {
                setError(failure instanceof Error ? failure.message : 'Не вдалося завантажити видалені декларації.');
                if (operation === 'reset') {
                    setItems([]);
                    setCount({});
                    setCursor(null);
                    setCanRestore(false);
                }
            }
        } finally {
            if (requestRef.current === request) {
                locked.current = null;
                if (!quiet) setBusy(null);
            }
        }
    }

    useEffect(() => {
        switching.current = false;
        void load(currentFilter.current, 'reset');
        function resetCompany() {
            switching.current = true;
            requestRef.current++;
            locked.current = null;
            pages.current = 1;
            monitorUntil.current = 0;
            observedPending.current = false;
            currentFilter.current = fieldsToFilter(initialFields);
            setFields(initialFields);
            setApplied(initialFields);
            setItems([]);
            setSelected(new Set());
            setAllMatching(false);
            setReceipt(null);
            setRecent([]);
            setCount({});
            setCursor(null);
            setCanRestore(false);
            setError(null);
            setBusy('loading');
        }
        function checkCompany() {
            switching.current = false;
            void load(currentFilter.current, 'reset');
        }
        function poll() {
            if ((!observedPending.current && Date.now() > monitorUntil.current)
                || document.visibilityState === 'hidden' || navigator.onLine === false) return;
            void load(currentFilter.current, 'poll');
        }
        const timer = window.setInterval(poll, 8_000);
        window.addEventListener('companySwitchStart', resetCompany);
        window.addEventListener('companySwitchEnd', checkCompany);
        window.addEventListener('online', poll);
        document.addEventListener('visibilitychange', poll);
        return () => {
            requestRef.current++;
            locked.current = null;
            switching.current = true;
            window.clearInterval(timer);
            window.removeEventListener('companySwitchStart', resetCompany);
            window.removeEventListener('companySwitchEnd', checkCompany);
            window.removeEventListener('online', poll);
            document.removeEventListener('visibilitychange', poll);
        };
    }, []);

    function interruptQuietRead() {
        if (locked.current === 'poll') {
            requestRef.current++;
            locked.current = null;
        }
        return locked.current === null;
    }

    function apply(next: Fields) {
        if (busy || switching.current) return;
        if (next.from && next.to && next.from > next.to) {
            setError('Початкова дата має бути не пізнішою за кінцеву.');
            return;
        }
        // A background status refresh must not swallow an explicit filter request.
        if (!interruptQuietRead()) return;
        currentFilter.current = fieldsToFilter(next);
        setApplied(next);
        setSelected(new Set());
        setAllMatching(false);
        void load(currentFilter.current, 'reset');
    }

    function toggle(item: Item) {
        if (!canRestore || allMatching || !item.eligible || pending(item) || busy) return;
        setSelected((previous) => {
            const next = new Set(previous);
            if (next.has(item.id)) next.delete(item.id);
            else next.add(item.id);
            return next;
        });
    }

    async function queue() {
        if (busy || switching.current || !canRestore || dirty || (!allMatching && !selected.size)) return;
        if (!interruptQuietRead()) return;
        const request = ++requestRef.current;
        const selection = allMatching ? { filter: currentFilter.current } : { ids: [...selected] };
        locked.current = 'queue';
        setBusy('queuing');
        setError(null);
        setReceipt(null);
        let refresh = false;
        try {
            const response = await queueDeletedDeclarationRestores(selection);
            if (requestRef.current !== request) return;
            if (!response.success) {
                setError(response.error);
                return;
            }
            setReceipt({ queued: response.queued, alreadyQueued: response.alreadyQueued });
            setSelected(new Set());
            setAllMatching(false);
            if (response.queued > 0 || response.alreadyQueued > 0) monitorUntil.current = Date.now() + 60_000;
            refresh = true;
        } catch {
            if (requestRef.current === request) setError('Не вдалося підтвердити постановку в чергу. Оновіть список перед повторною спробою.');
        } finally {
            if (requestRef.current === request) {
                locked.current = null;
                setBusy(null);
                if (refresh) void load(currentFilter.current, 'poll');
            }
        }
    }

    return <Card>
        <CardHeader><CardTitle>Видалені декларації</CardTitle></CardHeader>
        <CardContent className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">
                Видалені декларації не повертаються автоматично. Виберіть записи, які хочете відновити в архіві.
            </p>
            <form onSubmit={(event) => { event.preventDefault(); apply(fields); }}>
                <fieldset disabled={busy !== null} className="flex flex-wrap items-end gap-3">
                    <label className="space-y-1 text-sm font-medium">
                        <span className="block">Тип дати</span>
                        <select className="rounded-lg border border-slate-300 bg-transparent px-2 py-1.5 dark:border-slate-600"
                            value={fields.basis} onChange={(event) => setFields({ ...fields, basis: event.target.value as Filter['basis'] })}>
                            <option value="deleted">Дата видалення</option>
                            <option value="archive">Дата декларації</option>
                        </select>
                    </label>
                    <DateControl id="restore-date-from" label="Від" value={fields.from} onChange={(from) => setFields({ ...fields, from })} />
                    <DateControl id="restore-date-to" label="До" value={fields.to} onChange={(to) => setFields({ ...fields, to })} />
                    <Button type="submit" variant="outline" size="sm">Застосувати</Button>
                    <div className="flex flex-wrap gap-1">
                        {[7, 30].map((days) => <Button key={days} type="button" size="sm" variant="ghost" onClick={() => {
                            const next = { ...fields, ...datePreset(days) };
                            setFields(next);
                            apply(next);
                        }}>Останні {days} днів</Button>)}
                        <Button type="button" size="sm" variant="ghost" onClick={() => {
                            const next = { ...fields, from: '', to: '' };
                            setFields(next);
                            apply(next);
                        }}>Усі дати</Button>
                    </div>
                </fieldset>
            </form>
            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
            {busy === 'loading' && <p role="status">Завантажуємо список…</p>}
            {busy === 'queuing' && <p role="status">Ставимо в чергу…</p>}
            {receipt && <p role="status" className="rounded-lg bg-slate-100 p-3 text-sm dark:bg-slate-800">
                Додано до черги: {receipt.queued}. Уже в черзі: {receipt.alreadyQueued}. Відновлення відбувається у фоні.
            </p>}
            {!busy && !error && !items.length && <p className="text-sm text-slate-500">За вибраним періодом немає видалених декларацій.</p>}
            {count.total !== undefined && <p className="text-sm text-slate-500">Знайдено: {count.total}. Можна відновити: {count.eligible ?? '—'}.</p>}
            {canRestore && (count.eligible ?? items.filter((item) => item.eligible && !pending(item)).length) > 0 &&
                <label className="flex items-start gap-2 text-sm font-medium">
                    <input type="checkbox" checked={allMatching} disabled={busy !== null || dirty}
                        onChange={(event) => setAllMatching(event.target.checked)} />
                    Усі доступні записи{applied.from || applied.to ? ' за вибраними датами' : ' за весь час'}, включно з іншими сторінками
                </label>}
            {items.length > 0 && <fieldset disabled={busy !== null} className="space-y-2">
                <legend className="mb-2 text-sm text-slate-500">
                    {!canRestore ? 'У вас немає дозволу на відновлення.'
                        : allMatching ? 'Вибрано всі доступні записи за застосованим фільтром.' : `Вибрано: ${selected.size}`}
                </legend>
                {items.map((item) => <label key={item.id} className="flex gap-3 rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                    <input type="checkbox" className="mt-1 h-4 w-4"
                        checked={selected.has(item.id) || (allMatching && item.eligible && !pending(item))}
                        disabled={!canRestore || allMatching || !item.eligible || pending(item)}
                        onChange={() => toggle(item)} />
                    <span>
                        <span className="block break-all font-medium">{item.mrn || 'Номер декларації відсутній'}</span>
                        <span className="block text-sm text-slate-500">Дата декларації: {item.archiveDate ? formatDate(item.archiveDate, archiveDate) : 'невідома'}</span>
                        <span className="block text-sm text-slate-500">Видалено: {formatDate(item.deletedAt, deletedDate)}</span>
                        {item.restoreState && <span className="block text-sm">{stateCopy[item.restoreState]}{item.restoreMessage ? `: ${item.restoreMessage}` : ''}</span>}
                        {!item.eligible && !item.restoreState && <span className="block text-sm text-slate-500">Цей запис не можна відновити.</span>}
                    </span>
                </label>)}
            </fieldset>}
            <div className="flex flex-wrap gap-3">
                {canRestore && items.length > 0 && <Button type="button" onClick={queue}
                    disabled={busy !== null || dirty || (!allMatching && !selected.size)}>
                    {allMatching ? 'Поставити всі вибрані в чергу' : 'Поставити вибрані в чергу'}
                </Button>}
                {cursor && <Button type="button" variant="outline" disabled={busy !== null}
                    onClick={() => {
                        if (busy || !interruptQuietRead()) return;
                        void load(currentFilter.current, 'more', cursor);
                    }}>Показати ще</Button>}
                <Button type="button" variant="outline" disabled={busy !== null}
                    onClick={() => {
                        if (busy || !interruptQuietRead()) return;
                        void load(currentFilter.current, 'reset');
                    }}>Оновити список видалених</Button>
            </div>
            {recent.length > 0 && <div className="space-y-2">
                <h3 className="font-medium">Останні спроби відновлення</h3>
                <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                    {recent.map((row) => <li key={row.id} className="space-y-1 py-2 text-sm">
                        <p><strong>{row.mrn || 'Номер декларації відсутній'}</strong>: {stateCopy[row.status]}</p>
                        <p className="text-slate-500">{formatDate(row.updatedAt, deletedDate)}{row.message ? ` · ${row.message}` : ''}</p>
                    </li>)}
                </ul>
            </div>}
        </CardContent>
    </Card>;
}
