'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarDays, CheckCircle2, Clock3, ListFilter, RefreshCw, RotateCcw, TriangleAlert } from 'lucide-react';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@/components/ui';
import { listDeletedDeclarations, queueDeletedDeclarationRestores } from '@/actions/deleted-declarations';
import styles from './sync-register.module.css';

type Filter = { basis: 'deleted' | 'archive'; from?: string; to?: string };
type Fields = { basis: Filter['basis']; from: string; to: string };
type Item = {
    id: string;
    mrn: string | null;
    deletedAt: string | Date;
    archiveDate?: string | Date | null;
    eligible: boolean;
    unavailableReason?: string | null;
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
        <div className="flex min-w-0 items-center gap-1">
            <input ref={input} id={id} type="date" value={value} onChange={(event) => onChange(event.target.value)}
                className="h-9 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900 dark:[color-scheme:dark]" />
            <Button type="button" variant="outline" size="sm" onClick={openPicker} aria-label={`Відкрити календар: ${label}`}>
                <CalendarDays className="h-4 w-4" aria-hidden="true" />
            </Button>
        </div>
    </div>;
}

export default function DeletedDeclarations({ selectedCompanyId, modern = false }: { selectedCompanyId?: string; modern?: boolean } = {}) {
    return <RestoreCompanyPanel key={selectedCompanyId ?? 'active'} selectedCompanyId={selectedCompanyId} modern={modern} />;
}

function RestoreCompanyPanel({ selectedCompanyId, modern }: { selectedCompanyId?: string; modern: boolean }) {
    const [company, setCompany] = useState<{ id: string; name: string } | null>(null);
    const companyRef = useRef<string | null>(null);
    const [confirmation, setConfirmation] = useState<{ retry?: Item } | null>(null);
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
        const expectedCompany = selectedCompanyId ?? (operation === 'reset' ? null : companyRef.current);
        let scopeChanged = false;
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
            let target: { id: string; name: string } | null = null;
            for (let page = 0; page < pageLimit; page++) {
                const previousCursor = next;
                const response = await (selectedCompanyId
                    ? listDeletedDeclarations(previousCursor ?? undefined, filter, selectedCompanyId)
                    : listDeletedDeclarations(previousCursor ?? undefined, filter));
                if (requestRef.current !== request) return;
                if (!response.success) {
                    scopeChanged = /доступ/i.test(response.error ?? '');
                    throw new Error(response.error || 'Не вдалося завантажити видалені декларації.');
                }
                const pageCompany = 'company' in response ? response.company : null;
                if (expectedCompany && response.canRestore && pageCompany?.id !== expectedCompany) {
                    scopeChanged = true;
                    throw new Error('Компанія змінилася. Оновіть список.');
                }
                if (target && pageCompany?.id !== target.id) {
                    scopeChanged = true;
                    throw new Error('Компанія змінилася. Оновіть список.');
                }
                target = pageCompany ?? null;
                scope = response.canRestore;
                response.items.forEach((item) => fetched.set(item.id, item));
                if (page === 0) {
                    found = { eligible: response.eligibleCount, total: response.totalCount };
                    activity = response.recentRestores ?? [];
                }
                next = response.nextCursor && response.nextCursor !== previousCursor ? response.nextCursor : null;
                if (!next) break;
            }
            companyRef.current = target?.id ?? null;
            setCompany(target);
            if (!scope) setConfirmation(null);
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
            if (requestRef.current === request && (!quiet || selectedCompanyId || scopeChanged)) {
                setError(failure instanceof Error ? failure.message : 'Не вдалося завантажити видалені декларації.');
                if (operation === 'reset' || selectedCompanyId || scopeChanged) {
                    companyRef.current = null;
                    setCompany(null);
                    setConfirmation(null);
                    setSelected(new Set());
                    setAllMatching(false);
                    setRecent([]);
                    setReceipt(null);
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
            if (selectedCompanyId) return;
            switching.current = true;
            requestRef.current++;
            locked.current = null;
            pages.current = 1;
            monitorUntil.current = 0;
            observedPending.current = false;
            currentFilter.current = fieldsToFilter(initialFields);
            companyRef.current = null;
            setCompany(null);
            setConfirmation(null);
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
            if (selectedCompanyId) return;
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
    }, [selectedCompanyId]);

    function interruptQuietRead() {
        if (locked.current === 'poll') {
            requestRef.current++;
            locked.current = null;
        }
        return locked.current === null;
    }

    function apply(next: Fields) {
        setConfirmation(null);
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
        setConfirmation(null);
        if (!canRestore || allMatching || !item.eligible || pending(item) || busy) return;
        setSelected((previous) => {
            const next = new Set(previous);
            if (next.has(item.id)) next.delete(item.id);
            else next.add(item.id);
            return next;
        });
    }

    function confirmOrQueue(retryItem?: Item) {
        if (selectedCompanyId) {
            if (company?.id === selectedCompanyId) setConfirmation({ retry: retryItem });
        } else {
            void queue(retryItem);
        }
    }

    async function queue(retryItem?: Item) {
        if (busy || switching.current || !canRestore || dirty || (selectedCompanyId && company?.id !== selectedCompanyId)) return;
        if (retryItem ? !retryItem.eligible || retryItem.restoreState !== 'failed'
            : !allMatching && !selected.size) return;
        if (!interruptQuietRead()) return;
        const request = ++requestRef.current;
        const selection = retryItem ? { ids: [retryItem.id] } : allMatching ? { filter: currentFilter.current } : { ids: [...selected] };
        setConfirmation(null);
        locked.current = 'queue';
        setBusy('queuing');
        setError(null);
        setReceipt(null);
        let refresh = false;
        try {
            const response = await (company
                ? queueDeletedDeclarationRestores(selection, { companyId: company.id, mode: selectedCompanyId ? 'selected' : 'active' })
                : queueDeletedDeclarationRestores(selection));
            if (requestRef.current !== request) return;
            if (!response.success) {
                setError(response.error);
                if (selectedCompanyId && /доступ|компанія змінилися/i.test(response.error)) {
                    setCanRestore(false);
                    setItems([]);
                    setSelected(new Set());
                    setAllMatching(false);
                    setCursor(null);
                    setRecent([]);
                    setCount({});
                }
                return;
            }
            setReceipt({ queued: response.queued, alreadyQueued: response.alreadyQueued });
            if (retryItem) {
                setSelected((previous) => new Set([...previous].filter((id) => id !== retryItem.id)));
            } else {
                setSelected(new Set());
                setAllMatching(false);
            }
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

    const hasRange = Boolean(applied.from || applied.to);
    const eligible = count.eligible ?? items.filter((item) => item.eligible && !pending(item)).length;
    const selectedInfo = allMatching
        ? count.eligible === undefined ? 'Вибрано: усі, що відповідають фільтру' : `Вибрано за фільтром: ${count.eligible}`
        : `Вибрано: ${selected.size}`;
    const totals = recent.reduce((result, row) => {
        if (row.status === 'failed') result.failed++;
        else if (row.status === 'restored') result.restored++;
        else result.waiting++;
        return result;
    }, { waiting: 0, restored: 0, failed: 0 });

    return <Card className={modern ? styles.restoreOperations : undefined}>
        <CardHeader className={modern ? styles.surfaceHeader : "pb-3"}>
            <CardTitle>Видалені декларації</CardTitle>
            {company && <p className="text-sm break-words"><strong>Компанія:</strong> {company.name}</p>}
            <p className="text-sm text-slate-600 dark:text-slate-300">
                MRNode не повертає їх автоматично. Щоб повернути декларації в архів, вибери записи нижче.
            </p>
        </CardHeader>
        <CardContent className="space-y-5">
            <section aria-label="Фільтри й вибір" className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50/80 dark:border-slate-700 dark:bg-slate-900/50">
                <form className="space-y-3 p-3 sm:p-4" onSubmit={(event) => { event.preventDefault(); apply(fields); }}>
                    <p className="flex items-center gap-2 text-sm font-semibold">
                        <ListFilter aria-hidden="true" className="h-4 w-4 text-slate-500" /> Період
                    </p>
                    <fieldset disabled={busy !== null} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
                        <label className="min-w-0 space-y-1 text-sm font-medium">
                            <span className="block">Тип дати</span>
                            <select className="h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-900"
                                value={fields.basis} onChange={(event) => setFields({ ...fields, basis: event.target.value as Filter['basis'] })}>
                                <option value="deleted">Дата видалення</option>
                                <option value="archive">Дата декларації</option>
                            </select>
                        </label>
                        <DateControl id="restore-date-from" label="Від" value={fields.from} onChange={(from) => setFields({ ...fields, from })} />
                        <DateControl id="restore-date-to" label="До" value={fields.to} onChange={(to) => setFields({ ...fields, to })} />
                        <Button type="submit" variant="outline" size="sm">Застосувати</Button>
                    </fieldset>
                    <div className="flex flex-wrap items-center gap-2">
                        {[1, 7, 30].map((days) => <Button key={days} type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => {
                            const next = { ...fields, ...datePreset(days) };
                            setFields(next);
                            apply(next);
                        }}>{days === 1 ? 'Сьогодні' : `Останні ${days} днів`}</Button>)}
                        <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => {
                            const next = { ...fields, from: '', to: '' };
                            setFields(next);
                            apply(next);
                        }}>Усі дати</Button>
                    </div>
                </form>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-3 py-3 text-sm dark:border-slate-700 sm:px-4">
                    <span className="text-slate-600 dark:text-slate-300">
                        {count.total === undefined ? 'Список за вибраним періодом' : `Знайдено: ${count.total} · Можна відновити: ${count.eligible ?? '—'}`}
                    </span>
                    {canRestore && eligible > 0 && <label className="flex items-center gap-2 font-semibold">
                        <input type="checkbox" checked={allMatching} disabled={busy !== null || dirty}
                            onChange={(event) => { setConfirmation(null); setAllMatching(event.target.checked); }} />
                        {hasRange ? 'Вибрати всі за період' : 'Вибрати всі за весь час'}
                        <span className="sr-only"> (включно з іншими сторінками)</span>
                    </label>}
                </div>
            </section>

            {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/50 dark:text-red-300">{error}</p>}
            {busy === 'loading' && <p role="status" className="text-sm text-slate-600 dark:text-slate-300">Завантажуємо список…</p>}
            {canRestore && items.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/80 p-3 dark:border-blue-900 dark:bg-blue-950/40 sm:p-4">
                <div>
                    <p className="text-sm font-semibold" aria-live="polite">{selectedInfo}</p>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                        {dirty ? 'Спочатку застосуй новий період.'
                            : allMatching ? 'Включно з іншими сторінками. Записи в черзі не дублюються.'
                                : 'Після натискання MRNode відновить записи у фоні. Вкладку можна закрити.'}
                    </p>
                </div>
                <Button type="button" onClick={() => confirmOrQueue()} disabled={busy !== null || dirty || (!allMatching && !selected.size)}>
                    {busy === 'queuing' ? 'Додаємо до черги…' : 'Відновити вибрані'}<ArrowRight aria-hidden="true" className="ml-2 h-4 w-4" />
                </Button>
            </div>}
            {confirmation && company && canRestore && !dirty && <section aria-label="Підтвердження відновлення"
                className="space-y-3 rounded-xl border border-blue-300 p-4 dark:border-blue-800">
                <p className="break-words"><strong>Відновлення в компанії:</strong> {company.name}</p>
                <p className="text-sm">{confirmation.retry
                    ? `Повторити відновлення МД ${confirmation.retry.mrn ?? ''}`
                    : allMatching ? 'Відновити всі доступні декларації за застосованим фільтром, включно з іншими сторінками.'
                        : `Декларацій вибрано: ${selected.size}.`}</p>
                <div className="flex flex-wrap gap-2">
                    <Button type="button" onClick={() => void queue(confirmation.retry)}>Додати відновлення до черги</Button>
                    <Button type="button" variant="outline" onClick={() => setConfirmation(null)}>Скасувати</Button>
                </div>
            </section>}
            {(receipt || recent.length > 0) && <section className="space-y-3" aria-label="Підсумок відновлення">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="font-semibold">Підсумок відновлення</h3>
                    {recent.length > 0 && <span className="text-xs text-slate-600 dark:text-slate-300">Останні {recent.length} спроб</span>}
                </div>
                {receipt && <p role="status" className="text-sm text-slate-700 dark:text-slate-200">
                    Додано до черги: {receipt.queued}. Уже в черзі: {receipt.alreadyQueued}. Вкладку можна закрити.
                </p>}
                {recent.length > 0 &&
                    <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <div className="rounded-lg bg-slate-100 p-3 dark:bg-slate-800">
                            <dt className="flex items-center gap-2 text-xs"><Clock3 aria-hidden="true" className="h-4 w-4" /> У черзі або в роботі</dt>
                            <dd className="text-xl font-semibold">{totals.waiting}</dd>
                        </div>
                        <div className="rounded-lg bg-emerald-50 p-3 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
                            <dt className="flex items-center gap-2 text-xs"><CheckCircle2 aria-hidden="true" className="h-4 w-4" /> Відновлено</dt>
                            <dd className="text-xl font-semibold">{totals.restored}</dd>
                        </div>
                        <div className="rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                            <dt className="flex items-center gap-2 text-xs"><TriangleAlert aria-hidden="true" className="h-4 w-4" /> Не вдалося</dt>
                            <dd className="text-xl font-semibold">{totals.failed}</dd>
                        </div>
                    </dl>
                }
            </section>}
            {!busy && !error && !items.length && <p className="rounded-lg border border-dashed border-slate-200 p-4 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
                {canRestore ? 'За вибраним періодом немає видалених декларацій.' : 'Права цього облікового запису не дозволяють відновлювати декларації.'}
            </p>}
            {items.length > 0 && <fieldset disabled={busy !== null} className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
                <legend className="sr-only">Список видалених декларацій</legend>
                <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                    {items.map((item) => <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-3 sm:items-center sm:px-4">
                        <label className="flex min-w-0 flex-1 items-start gap-3">
                            <input type="checkbox" className="mt-1 h-4 w-4 shrink-0"
                                checked={selected.has(item.id) || (allMatching && item.eligible && !pending(item))}
                                disabled={!canRestore || allMatching || !item.eligible || pending(item)}
                                onChange={() => toggle(item)} />
                            <span className="min-w-0">
                                <span className="block break-all font-semibold">{item.mrn || 'Номер декларації відсутній'}</span>
                                <span className="block text-xs text-slate-600 dark:text-slate-300">
                                    Декларація: {item.archiveDate ? formatDate(item.archiveDate, archiveDate) : 'дата невідома'}
                                    {' · '}Видалено: {formatDate(item.deletedAt, deletedDate)}
                                </span>
                                {item.restoreState && <span className={`mt-1 block text-xs ${item.restoreState === 'failed'
                                    ? 'text-red-700 dark:text-red-300' : 'text-slate-600 dark:text-slate-300'}`}>
                                    {stateCopy[item.restoreState]}{item.restoreMessage ? `: ${item.restoreMessage}` : ''}
                                </span>}
                                {!item.eligible && !item.restoreState && <span className="mt-1 block text-xs text-slate-600 dark:text-slate-300">
                                    {item.unavailableReason || 'Цей запис не можна відновити.'}
                                </span>}
                            </span>
                        </label>
                        {canRestore && item.eligible && item.restoreState === 'failed' && <Button type="button" size="sm" variant="outline"
                            disabled={busy !== null || dirty} onClick={() => confirmOrQueue(item)}
                            aria-label={`Повторити відновлення: ${item.mrn || 'декларація без номера'}`}>
                            <RotateCcw aria-hidden="true" className="mr-1 h-3.5 w-3.5" /> Повторити
                        </Button>}
                    </li>)}
                </ul>
            </fieldset>}

            <div className="flex flex-wrap items-center gap-2">
                {cursor && <Button type="button" size="sm" variant="outline" disabled={busy !== null}
                    onClick={() => { if (!busy && interruptQuietRead()) void load(currentFilter.current, 'more', cursor); }}>Показати ще</Button>}
                <Button type="button" size="sm" variant="ghost" disabled={busy !== null}
                    onClick={() => { if (!busy && interruptQuietRead()) void load(currentFilter.current, 'reset'); }}>
                    <RefreshCw aria-hidden="true" className="mr-1 h-4 w-4" /> Оновити список видалених
                </Button>
            </div>

            {recent.length > 0 && <section className="space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700" aria-label="Журнал відновлення">
                <h3 className="font-semibold">Останні спроби відновлення</h3>
                    <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                        {recent.map((row) => <li key={row.id} className="space-y-1 py-2 text-sm">
                            <p><strong>{row.mrn || 'Номер декларації відсутній'}</strong>: {stateCopy[row.status]}</p>
                            <p className="text-xs text-slate-600 dark:text-slate-300">{formatDate(row.updatedAt, deletedDate)}{row.message ? ` · ${row.message}` : ''}</p>
                        </li>)}
                    </ul>
            </section>}
        </CardContent>
    </Card>;
}
