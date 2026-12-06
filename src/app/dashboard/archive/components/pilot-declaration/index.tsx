'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowUpRight, X } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui';
import { FORM_FIELDS } from './form-fields';
import styles from './pilot-declaration.module.css';

type BoxValue = string | number | readonly (string | number)[] | null;
export type PilotDeclarationBoxes = Partial<Record<string, BoxValue>>;
export type PilotDeclarationRecord = {
    mrn?: string | null;
    date?: string | null;
    type?: string | null;
    status?: string | null;
    fullDetailsHref?: string | null;
};
export type PilotDeclarationDrawerProps = {
    open: boolean;
    onClose: () => void;
    record: PilotDeclarationRecord;
    boxes?: PilotDeclarationBoxes | null;
    state?: 'loading' | 'ready' | 'unavailable';
    onFullDetails?: () => void;
};

const dateFormat = new Intl.DateTimeFormat('uk-UA', { dateStyle: 'medium', timeZone: 'Europe/Kyiv' });
const subscribeToMount = () => () => {};
const clientMounted = () => true;
const serverMounted = () => false;
const numberFormat = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 8 });
const cleanText = (text?: string | null) => text?.trim() || null;
const formatDate = (value?: string | null) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? dateFormat.format(date) : null;
};

function boxRows(boxes: PilotDeclarationBoxes | null | undefined, key: string): string[] {
    const value = boxes?.[key];
    const rows = Array.isArray(value) ? value : [value];
    return rows.flatMap((item: unknown) => {
        if (typeof item === 'number') return Number.isFinite(item) ? [numberFormat.format(item)] : [];
        if (typeof item !== 'string') return [];
        const text = cleanText(item);
        return text ? [text] : [];
    });
}

function DeclarationPaper({ boxes }: { boxes: PilotDeclarationBoxes | null | undefined }) {
    const id = useId();
    const [selected, setSelected] = useState<string | null>(null);
    const selectedField = FORM_FIELDS.find(([key]) => key === selected);
    const selectedRows = selected ? boxRows(boxes, selected) : [];
    const selectionOrigin = useRef<HTMLElement | SVGElement | null>(null);
    const dialogHeading = useRef<HTMLHeadingElement>(null);
    const selector = useRef<HTMLSelectElement>(null);

    function select(key: string, trigger: HTMLElement | SVGElement) {
        selectionOrigin.current = trigger;
        if (selected === key) dialogHeading.current?.focus();
        else setSelected(key);
    }

    useEffect(() => {
        if (selected) dialogHeading.current?.focus();
    }, [selected]);

    function openByKeyboard(event: KeyboardEvent<SVGGElement>, key: string) {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        select(key, event.currentTarget);
    }

    return (
        <section className="space-y-4" aria-label="Графи першої сторінки">
            <div>
                <h3 className="text-lg font-semibold">Перша сторінка митної декларації</h3>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Виберіть графу на бланку або у списку, щоб прочитати її значення.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={(event) => select('31', event.currentTarget)}>Графа 31 · Товари</Button>
                <Button type="button" variant="outline" size="sm" onClick={(event) => select('47', event.currentTarget)}>Графа 47 · Платежі</Button>
            </div>
            <label className="block text-sm font-medium" htmlFor={`${id}-choose`}>Вибрати графу</label>
            <select ref={selector} id={`${id}-choose`} value={selected ?? ''} onChange={(event) => {
                if (event.target.value) select(event.target.value, event.currentTarget);
            }} className={styles.graphSelect}>
                <option value="" disabled>Номер і назва графи</option>
                {FORM_FIELDS.map(([key, , , , , label]) => <option value={key} key={key}>{key} · {label}</option>)}
            </select>
            {selectedField && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby={`${id}-selected`}>
                    <h4 ref={dialogHeading} tabIndex={-1} id={`${id}-selected`} className="font-semibold">
                        Графа {selectedField[0]} · {selectedField[5]}
                    </h4>
                    {selectedRows.length ? (
                        <div className="mt-2 space-y-2">
                            {selectedRows.map((row, index) => <p key={index} className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row}</p>)}
                        </div>
                    ) : <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Для цієї графи немає доступних даних.</p>}
                    <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => {
                        if (selectionOrigin.current?.isConnected) selectionOrigin.current.focus();
                        else selector.current?.focus();
                    }}><ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />До вибору графи</Button>
                </div>
            )}
            <svg className={styles.paper} viewBox="12 20 858 1200" role="group" aria-label="Бланк першої сторінки митної декларації">
                <defs>
                    {FORM_FIELDS.map(([key, x, y, width, height], index) => (
                        <clipPath id={`${id}-field-${index}`} key={key}>
                            <rect x={x + 1} y={y + 1} width={width - 2} height={height - 2} />
                        </clipPath>
                    ))}
                </defs>
                <text x="20" y="50" className={styles.paperLabel}>УКРАЇНА</text>
                <g className={styles.staticBands} aria-hidden="true">
                    <rect x="18" y="57" width="31" height="433" /><rect x="49" y="57" width="31" height="433" />
                    <rect x="18" y="490" width="62" height="161" /><rect x="18" y="651" width="62" height="92" />
                    <rect x="18" y="743" width="62" height="181" /><rect x="18" y="924" width="62" height="181" />
                    <text x="28" y="81">3</text><text x="60" y="81">8</text>
                    <text transform="translate(37 375) rotate(-90)">Примірник для відправника / експортера</text>
                    <text transform="translate(68 365) rotate(-90)">Примірник для одержувача</text>
                </g>
                {FORM_FIELDS.map(([key, x, y, width, height, label], index) => {
                    const rows = boxRows(boxes, key).flatMap((row) => row.split(/\r?\n/)).slice(0, Math.max(1, Math.floor((height - (key === '47' ? 32 : 19)) / 16)));
                    return (
                        <g key={key} className={styles.field} tabIndex={0} role="button" aria-pressed={selected === key}
                            aria-label={`Графа ${key}: ${label}`} onClick={(event) => select(key, event.currentTarget)}
                            onKeyDown={(event) => openByKeyboard(event, key)}>
                            <title>{`Графа ${key} · ${label}`}</title>
                            <rect className={styles.fieldBorder} x={x} y={y} width={width} height={height} />
                            <g clipPath={`url(#${id}-field-${index})`} aria-hidden="true" pointerEvents="none">
                                <text x={x + 4} y={y + 11} className={styles.paperLabel}>{key} {label}</text>
                                {rows.map((row, line) => <text key={line} x={x + 5} y={y + (key === '47' ? 36 : 26) + line * 16} className={styles.paperValue}>{row}</text>)}
                            </g>
                        </g>
                    );
                })}
                <g className={styles.taxGrid} aria-hidden="true" pointerEvents="none">
                    <path d="M80 763H469 M120 763V904 M233 763V904 M339 763V904 M452 763V904 M80 904H469" />
                    <text x="86" y="761">Вид</text><text x="127" y="761">Основа нарахування</text><text x="239" y="761">Ставка</text><text x="345" y="761">Сума</text>
                </g>
            </svg>
            <p className="text-xs text-slate-500 dark:text-slate-300">Візуальний перегляд даних. Не замінює оригінал митної декларації.</p>
        </section>
    );
}

export function PilotDeclarationDrawer({
    open, onClose, record, boxes, state = 'ready', onFullDetails,
}: PilotDeclarationDrawerProps) {
    const id = useId();
    const dialog = useRef<HTMLDialogElement>(null);
    const close = useRef<HTMLButtonElement>(null);
    const surfacePointerDown = useRef(false);
    const mounted = useSyncExternalStore(subscribeToMount, clientMounted, serverMounted);
    useEffect(() => {
        const element = dialog.current;
        if (!mounted || !open || !element) return;
        const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const bodyOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        if (!element.open) {
            if (typeof element.showModal === 'function') element.showModal();
            else element.open = true;
        }
        close.current?.focus();
        return () => {
            document.body.style.overflow = bodyOverflow;
            if (element.open) {
                if (typeof element.close === 'function') element.close();
                else element.open = false;
            }
            if (previouslyFocused?.isConnected) previouslyFocused.focus();
        };
    }, [mounted, open]);

    if (!mounted || !open) return null;
    const mrn = cleanText(record.mrn);
    const date = formatDate(record.date);
    const meta = [date, cleanText(record.type), cleanText(record.status)].filter(Boolean);
    const hasData = FORM_FIELDS.some(([key]) => boxRows(boxes, key).length > 0);
    const boxA = boxRows(boxes, 'A');
    const formBoxes = mrn && !boxA.some((row) => row.includes(mrn)) ? { ...boxes, A: [mrn, ...boxA] } : boxes;
    const heading = mrn || 'Митна декларація';
    function closeOnBackdrop(event: MouseEvent<HTMLDialogElement>) {
        if (surfacePointerDown.current && event.target === event.currentTarget) onClose();
        surfacePointerDown.current = false;
    }

    return createPortal(
        <dialog ref={dialog} className={styles.drawer} aria-modal="true" aria-labelledby={`${id}-title`}
            onCancel={(event) => { event.preventDefault(); onClose(); }}
            onPointerDown={(event) => { surfacePointerDown.current = event.target === event.currentTarget; }}
            onClick={closeOnBackdrop}>
            <div className={styles.frame}>
                <header className="border-b border-slate-200 px-4 py-4 sm:px-6 dark:border-slate-700">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-300">Картка декларації</p>
                            <h2 id={`${id}-title`} className="mt-1 break-all text-xl font-bold sm:text-2xl">{heading}</h2>
                            {meta.length > 0 && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{meta.join(' · ')}</p>}
                        </div>
                        <Button ref={close} type="button" size="sm" variant="outline" aria-label="Закрити картку декларації" onClick={onClose}>
                            <X className="h-5 w-5" aria-hidden="true" />
                        </Button>
                    </div>
                    {onFullDetails ? (
                        <Button type="button" className="mt-3" size="sm" variant="outline" onClick={onFullDetails}>
                            Повні дані <ArrowUpRight className="ml-1 h-4 w-4" aria-hidden="true" />
                        </Button>
                    ) : record.fullDetailsHref && (
                        <Link href={record.fullDetailsHref} className={styles.detailsLink}>
                            Повні дані <ArrowUpRight className="ml-1 h-4 w-4" aria-hidden="true" />
                        </Link>
                    )}
                </header>
                <div className={styles.scrollPane}>
                    {state === 'loading' ? <p role="status">Завантажуємо дані першої сторінки…</p>
                        : state === 'unavailable' ? <p role="status">Не вдалося відкрити візуальний перегляд. Спробуйте ще раз або відкрийте повні дані.</p>
                        : <>
                            {!hasData && <p className="mb-4 rounded-lg bg-slate-100 p-3 text-sm dark:bg-slate-800" role="status">
                                {mrn ? 'Поки доступний лише реєстраційний номер. Решта граф ще без даних.' : 'Даних для заповнення бланка ще немає.'}
                            </p>}
                            <DeclarationPaper key={heading + (record.date ?? '')} boxes={formBoxes} />
                        </>}
                </div>
            </div>
        </dialog>,
        document.body,
    );
}
