'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, RotateCcw, X } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import { getArchiveAutocompleteSuggestions } from '@/actions/declarations';
import { lockDialogBackground } from '@/lib/dialog-scroll-lock';

const fields = [
    ['declarationType', 'Тип МД'],
    ['customsOffice', 'Митниця'],
    ['consignor', 'Відправник'],
    ['consignee', 'Отримувач'],
    ['representative', 'Декларант / представник'],
    ['carrier', 'Перевізник'],
    ['bank', 'Банк'],
    ['contractHolder', 'Контрактотримач'],
    ['hsCode', 'Код УКТЗЕД'],
] as const;

type Field = (typeof fields)[number][0];
type FilterKey = Field | 'dateFrom' | 'dateTo';
type Values = Record<FilterKey, string>;
const PAGE_LIMIT = 20;

interface Props {
    values: Values;
    companyIds?: string[];
    requireExactCompanies?: boolean;
    onChange: (key: FilterKey, value: string) => void;
    onClear: () => void;
    onClose?: () => void;
    desktopCurrency?: { value: string; onChange: (value: string) => void };
}

export default function InteractiveFilters({ values, companyIds, requireExactCompanies = false, onChange, onClear, onClose, desktopCurrency }: Props) {
    const desktop = !!desktopCurrency;
    const [openField, setOpenField] = useState<Field | null>(null);
    const [query, setQuery] = useState('');
    const [result, setResult] = useState<{ field: Field; query: string; contextKey: string; options: string[]; failed?: boolean } | null>(null);
    const [expanded, setExpanded] = useState(() => fields.slice(4).some(([key]) => !!values[key]));
    const [retry, setRetry] = useState(0);
    const dialog = useRef<HTMLDivElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const titleId = useId();
    const id = useId();

    useEffect(() => {
        if (desktop) return;
        const opener = document.activeElement;
        const unlock = lockDialogBackground();
        closeButton.current?.focus({ preventScroll: true });
        return () => {
            unlock();
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
        };
    }, [desktop]);

    useEffect(() => {
        if (desktop && openField) document.getElementById(`${id}-${openField}-search`)?.focus({ preventScroll: true });
    }, [desktop, openField, id]);

    const term = query.trim();
    // The open field doesn't constrain its own choices, even as multiple types are selected.
    const contextKey = JSON.stringify({ values: { ...values, ...(openField ? { [openField]: '' } : {}), ...(desktopCurrency ? { currency: desktopCurrency.value } : {}) }, companyIds });
    useEffect(() => {
        if (!openField) return;
        const context: { values: Values; companyIds?: string[] } = JSON.parse(contextKey);
        let current = true;
        const timer = window.setTimeout(async () => {
            try {
                const options = await getArchiveAutocompleteSuggestions(openField, term, context.values, context.companyIds, PAGE_LIMIT, true,
                    ...((requireExactCompanies ? [true] : []) as [boolean?]));
                if (current) setResult({ field: openField, query: term, contextKey, options });
            } catch {
                if (current) setResult({ field: openField, query: term, contextKey, options: [], failed: true });
            }
        }, term ? 220 : 0);
        return () => {
            current = false;
            window.clearTimeout(timer);
        };
    }, [contextKey, openField, requireExactCompanies, retry, term]);

    const closeField = () => {
        setOpenField(null);
        setQuery('');
        setResult(null);
    };

    const renderField = ([field, label]: typeof fields[number]) => {
        const open = openField === field;
        const multi = field === 'declarationType';
        const selected = values[field];
        const chosen = multi ? selected.split(',').map(value => value.trim()).filter(Boolean) : selected ? [selected] : [];
        const matching = result?.field === field && result.query === term && result.contextKey === contextKey ? result : null;
        const toggleOption = (option: string) => {
            if (multi) {
                onChange(field, (chosen.includes(option) ? chosen.filter(x => x !== option) : [...chosen, option]).join(', '));
            } else {
                onChange(field, option);
                closeField();
                document.getElementById(`${id}-${field}`)?.focus({ preventScroll: true });
            }
        };
        return (
            <div key={field} className="min-w-0">
                <button id={`${id}-${field}`} type="button" aria-label={`${label} ${selected || 'Усі'}`} aria-expanded={open} aria-controls={`${id}-${field}-options`}
                    className="flex min-h-12 w-full items-center justify-between gap-2 rounded-lg border border-slate-300 px-3 py-2 text-left"
                    onClick={() => { closeField(); if (!open) setOpenField(field); }}>
                    <span className="min-w-0">
                        <span className="block text-sm font-medium text-slate-900">{label}</span>
                        <span className="block break-words text-sm text-slate-600">{selected || 'Усі'}</span>
                    </span>
                    <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 text-slate-500 ${open ? 'rotate-180' : ''}`} />
                </button>
                {open && (
                    <div id={`${id}-${field}-options`} className="mt-1 rounded-lg border border-slate-200 bg-slate-50 p-2">
                        <Input id={`${id}-${field}-search`} type="search" maxLength={120} aria-label={`Пошук: ${label}`} autoComplete="off"
                            placeholder="Введіть частину назви або коду" value={query}
                            className="min-h-11 text-base"
                            onChange={event => setQuery(event.target.value)} />
                        {selected && <button type="button" className="min-h-11 w-full px-2 text-left text-sm font-medium text-brand-blue"
                            onClick={() => onChange(field, '')}>Очистити вибір</button>}
                        {!matching && <p role="status" className="p-2 text-sm text-slate-600">Завантажуємо варіанти…</p>}
                        {matching?.failed && <button type="button" className="min-h-11 px-2 text-sm text-brand-blue"
                            onClick={() => { setResult(null); setRetry(count => count + 1); }}>Не вдалося завантажити. Спробувати ще раз</button>}
                        {matching && !matching.failed && matching.options.length === 0 &&
                            <p role="status" className="p-2 text-sm text-slate-600">Немає збігів</p>}
                        {matching && matching.options.length > 0 && (
                            <ul aria-label={`Варіанти: ${label}`} className={`divide-y divide-slate-200 pt-1 ${desktop ? "max-h-56 overflow-y-auto overscroll-contain" : ""}`}>
                                {matching.options.map(option => (
                                    <li key={option}>
                                        <button type="button" aria-pressed={chosen.includes(option)} onClick={() => toggleOption(option)}
                                            className="min-h-11 w-full break-words rounded-md px-2 py-2 text-left text-sm text-slate-900 aria-pressed:bg-blue-100">
                                            {option}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {desktop && !multi && term && !matching?.options.includes(term) && (
                            <button type="button" className="min-h-10 w-full break-words rounded-md px-2 text-left text-sm text-brand-blue"
                                onClick={() => toggleOption(term)}>Фільтрувати за «{term}»</button>
                        )}
                        {matching?.options.length === PAGE_LIMIT && <p className="px-2 py-1 text-xs text-slate-600">Уточніть пошук, щоб побачити інші варіанти.</p>}
                    </div>
                )}
            </div>
        );
    };

    if (desktopCurrency) return (
        <section aria-labelledby={titleId} className="rounded-lg border border-slate-200 bg-white p-4"
            onKeyDown={event => {
                if (event.key !== 'Escape' || !openField) return;
                event.preventDefault();
                document.getElementById(`${id}-${openField}`)?.focus({ preventScroll: true });
                closeField();
            }}>
            <div className="mb-3 flex items-center justify-between">
                <h3 id={titleId} className="text-sm font-semibold text-slate-900">Фільтри архіву</h3>
                <Button type="button" size="sm" variant="ghost" onClick={() => { closeField(); onClear(); }}>
                    <RotateCcw className="mr-1 size-4" /> Скинути всі
                </Button>
            </div>
            <div className="grid grid-cols-2 items-start gap-3 lg:grid-cols-3">
                <label className="min-w-0 text-sm text-slate-700">Дата від
                    <Input className="mt-1 min-h-11 min-w-0" type="date" value={values.dateFrom}
                        onChange={event => onChange('dateFrom', event.target.value)} />
                </label>
                <label className="min-w-0 text-sm text-slate-700">Дата до
                    <Input className="mt-1 min-h-11 min-w-0" type="date" value={values.dateTo}
                        onChange={event => onChange('dateTo', event.target.value)} />
                </label>
                <label className="min-w-0 text-sm text-slate-700">Валюта
                    <select value={desktopCurrency.value} onChange={event => desktopCurrency.onChange(event.target.value)}
                        className="mt-1 block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900">
                        <option value="all">Усі</option>
                        {['USD', 'EUR', 'UAH', 'GBP', 'PLN'].map(value => <option key={value} value={value}>{value}</option>)}
                    </select>
                </label>
                {fields.map(renderField)}
            </div>
        </section>
    );

    return (
        <div className="fixed inset-0 z-[60]">
            <div className="absolute inset-0 bg-black/40" onClick={onClose} />
            <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}
                className="absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col rounded-t-2xl border-t border-slate-200 bg-white"
                onKeyDown={event => {
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        if (openField) {
                            document.getElementById(`${id}-${openField}`)?.focus({ preventScroll: true });
                            closeField();
                        } else onClose?.();
                    }
                    if (event.key === 'Tab') {
                        const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])') ?? []);
                        const first = controls[0], last = controls.at(-1);
                        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                        if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
                    }
                }}>
                <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-1">
                    <h2 id={titleId} className="font-semibold text-slate-900">Фільтри архіву</h2>
                    <button ref={closeButton} type="button" aria-label="Закрити фільтри" onClick={onClose}
                        className="flex h-11 w-11 items-center justify-center text-slate-600"><X className="h-5 w-5" /></button>
                </div>
                <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 py-3">
                    <fieldset className="grid min-w-0 grid-cols-2 gap-2">
                        <legend className="mb-2 text-sm font-medium text-slate-900">Період</legend>
                        <label className="min-w-0 text-sm text-slate-700">Дата від
                            <Input className="mt-1 min-h-11 min-w-0 text-base" type="date" value={values.dateFrom}
                                onChange={event => onChange('dateFrom', event.target.value)} />
                        </label>
                        <label className="min-w-0 text-sm text-slate-700">Дата до
                            <Input className="mt-1 min-h-11 min-w-0 text-base" type="date" value={values.dateTo}
                                onChange={event => onChange('dateTo', event.target.value)} />
                        </label>
                    </fieldset>
                    {fields.slice(0, 4).map(renderField)}
                    <button type="button" aria-expanded={expanded} aria-controls={`${id}-more`}
                        onClick={() => {
                            if (expanded && fields.slice(4).some(([key]) => key === openField)) closeField();
                            setExpanded(!expanded);
                        }}
                        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 text-left text-sm font-medium text-slate-900">
                        Додаткові фільтри
                        {fields.slice(4).some(([key]) => !!values[key]) && <span className="ml-auto rounded bg-blue-100 px-2 py-0.5">
                            {fields.slice(4).filter(([key]) => !!values[key]).length}
                        </span>}
                        <ChevronDown aria-hidden="true" className={`h-4 w-4 ${expanded ? 'rotate-180' : ''}`} />
                    </button>
                    {expanded && <div id={`${id}-more`} className="space-y-3">{fields.slice(4).map(renderField)}</div>}
                </div>
                <div className="flex shrink-0 gap-3 border-t border-slate-200 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
                    <Button type="button" variant="outline" className="min-h-11 flex-1 gap-2" onClick={() => { closeField(); onClear(); }}>
                        <RotateCcw className="h-4 w-4" /> Скинути
                    </Button>
                    <Button type="button" variant="primary" className="min-h-11 flex-1" onClick={onClose}>Готово</Button>
                </div>
            </div>
        </div>
    );
}
