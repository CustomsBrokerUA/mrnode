'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, FileText, AlignLeft, X } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui';
import { FORM_FIELDS } from './form-fields';
import { PrintFace } from './print-face';
import type { DeclarationPrintData, PrintedGood } from '@/lib/declaration-pdf/model';
import { lockDialogBackground } from '@/lib/dialog-scroll-lock';
import { MobileWorkspaceSheet } from '../../../mobile/workspace-sheet';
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

type DetailControls = {
    items: readonly { number: number; label: string }[];
    activeItem: number;
    selectItem: (index: number) => void;
    description: string | null;
    openInvoice?: () => void;
    usdPerKg: number | null;
    rateLoading: boolean;
    openGoods: () => void;
    openPayments: () => void;
    openCustomsOffice: () => void;
};
const usdFormat = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

const goodsGraph = new Set(['31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47']);
type PaperPosition = { target: HTMLElement | SVGElement; main: HTMLElement | null; top: number; left: number; x: number; y: number };

function capturePaperPosition(target: HTMLElement | SVGElement): PaperPosition {
    const main = target.closest('main');
    return { target, main, top: main?.scrollTop ?? 0, left: main?.scrollLeft ?? 0,
        x: window.scrollX, y: window.scrollY };
}

function restorePaperScroll(position: PaperPosition) {
    const { main, top, left, x, y } = position;
    if (main?.isConnected) {
        if (main.scrollTop !== top) main.scrollTop = top;
        if (main.scrollLeft !== left) main.scrollLeft = left;
    }
    if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
}

function findSvgGraph(target: EventTarget) {
    const graph = target instanceof Element ? target.closest('[role="button"]') : null;
    return graph instanceof SVGElement ? graph : null;
}

type PrintSelection = { data: DeclarationPrintData; good: PrintedGood };

function detailedRows({ data, good }: PrintSelection, key: string): string[] {
    const notes = data.supplements.filter(row => row.box === key && (!row.item || row.item === good.number)).flatMap(row => row.lines);
    // Graph 50's complete print rows also include phones and driver records,
    // which are not part of the structured principal records in parties.
    const partyRows = key === '50' ? data.header[key]
        : data.parties[key]?.flatMap(party => [party.top, ...party.lines, party.bottom].filter(Boolean));
    const printed = partyRows
        ?? (key==='A' ? [data.mrn] : key==='3' ? ['1 | 1'] : key==='47'
            ? good.payments.map(([code,base,rate,amount,method])=>[code,base && `Основа: ${base}`,rate && `Ставка: ${rate}`,amount && `Сума: ${amount}`, method && `СП: ${method}`].filter(Boolean).join(' · '))
            : key==='B' ? data.paymentSummary.map(row=>row.filter(Boolean).join(' · '))
            : good.boxes[key] ?? data.header[key] ?? []);
    return [...new Set([...printed, ...notes])];
}

export function DeclarationPaper({ boxes, controls, mobileGraphSheet = false, printFace }: {
    boxes: PilotDeclarationBoxes | null | undefined; controls?: DetailControls; mobileGraphSheet?: boolean;
    printFace?: PrintSelection;
}) {
    const id = useId();
    const graphPanel = !!printFace || mobileGraphSheet;
    const [selected, setSelected] = useState<string | null>(null);
    const [graphOpen, setGraphOpen] = useState(false);
    const paperPosition = useRef<PaperPosition | null>(null);
    const pointerPaperPosition = useRef<PaperPosition | null>(null);
    const closeFrame = useRef<number | null>(null);
    const selectedField = FORM_FIELDS.find(([key]) => key === selected);
    const projectedRows = selected && printFace ? detailedRows(printFace, selected) : [];
    const selectedRows = projectedRows.length ? projectedRows
        : selected === '31' && graphPanel && controls?.description
        ? [controls.description] : selected ? boxRows(boxes, selected) : [];
    const selectedItem = selected && goodsGraph.has(selected) ? controls?.items[controls.activeItem]?.number : undefined;
    const selectionOrigin = useRef<HTMLElement | SVGElement | null>(null);
    const dialogHeading = useRef<HTMLHeadingElement>(null);
    const selector = useRef<HTMLSelectElement>(null);
    const fullDescription = useRef<HTMLDialogElement>(null);
    const releaseDescriptionLock = useRef<(() => void) | null>(null);
    const showItemPicker = !!controls && controls.items.length > 1;
    const description = printFace ? detailedRows(printFace, '31').join('\n') || controls?.description : controls?.description;
    const metric = controls?.usdPerKg != null ? usdFormat.format(controls.usdPerKg) : '—';
    const unlockDescription = () => {
        releaseDescriptionLock.current?.();
        releaseDescriptionLock.current = null;
    };
    useEffect(() => () => releaseDescriptionLock.current?.(), []);
    const openDescription = () => {
        const dialog = fullDescription.current;
        if (!dialog || dialog.open) return;
        dialog.showModal();
        releaseDescriptionLock.current = lockDialogBackground();
    };

    useEffect(() => () => {
        if (closeFrame.current !== null) cancelAnimationFrame(closeFrame.current);
    }, []);

    useEffect(() => {
        if (graphOpen && paperPosition.current) restorePaperScroll(paperPosition.current);
    }, [graphOpen]);

    function select(key: string, trigger: HTMLElement | SVGElement, pointerClick = false) {
        selectionOrigin.current = trigger;
        if (graphPanel) {
            const initial = pointerPaperPosition.current;
            pointerPaperPosition.current = null;
            paperPosition.current = pointerClick && initial?.target === trigger
                ? initial : capturePaperPosition(trigger);
            setSelected(key);
            setGraphOpen(true);
        } else if (selected === key) dialogHeading.current?.focus();
        else setSelected(key);
    }

    function closeGraph(afterClose?: () => void) {
        const before = paperPosition.current;
        paperPosition.current = null;
        setGraphOpen(false);
        if (closeFrame.current !== null) cancelAnimationFrame(closeFrame.current);
        // Native dialog cleanup returns focus; restore the correct inner scroller
        // after that cleanup, without moving a focused SVG box into a new position.
        closeFrame.current = requestAnimationFrame(() => {
            closeFrame.current = null;
            if (before?.target.isConnected) {
                before.target.focus({ preventScroll: true });
                restorePaperScroll(before);
            }
            afterClose?.();
        });
    }

    useEffect(() => {
        if (selected && !graphPanel) dialogHeading.current?.focus();
    }, [selected, graphPanel]);

    function openByKeyboard(event: KeyboardEvent<SVGGElement>, key: string) {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        select(key, event.currentTarget);
    }

    return (
        <section className={["space-y-4",mobileGraphSheet && styles.graphMobile,printFace && styles.printWorkspace].filter(Boolean).join(' ')} aria-label="Графи першої сторінки"
            onPointerDownCapture={event => {
                const graph = mobileGraphSheet && event.button === 0 ? findSvgGraph(event.target) : null;
                pointerPaperPosition.current = graph ? capturePaperPosition(graph) : null;
            }}
            onPointerCancelCapture={() => { pointerPaperPosition.current = null; }}
            onMouseDownCapture={event => {
                // A touch-generated mousedown can focus the SVG group and scroll the
                // entire paper before click. The sheet takes focus on open instead.
                if (mobileGraphSheet && event.button === 0 && findSvgGraph(event.target)) event.preventDefault();
            }}>
            <div>
                <h3 className={printFace ? "sr-only" : "text-lg font-semibold"}>Перша сторінка митної декларації</h3>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">Виберіть графу на бланку або у списку, щоб прочитати її значення.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={(event) => select('31', event.currentTarget)}>Графа 31 · Товари</Button>
                <Button type="button" variant="outline" size="sm" onClick={(event) => select('47', event.currentTarget)}>Графа 47 · Платежі</Button>
                {controls && <>
                    <Button type="button" variant="outline" size="sm" disabled={!controls.items.length} onClick={controls.openGoods}>Усі товари</Button>
                    <Button type="button" variant="outline" size="sm" onClick={controls.openPayments}>Платежі по МД</Button>
                </>}
            </div>
            <label className="block text-sm font-medium" htmlFor={`${id}-choose`}>Вибрати графу</label>
            <select ref={selector} id={`${id}-choose`} value={selected ?? ''} onChange={(event) => {
                if (event.target.value) select(event.target.value, event.currentTarget);
            }} className={styles.graphSelect}>
                <option value="" disabled>Номер і назва графи</option>
                {FORM_FIELDS.map(([key, , , , , label]) => <option value={key} key={key}>{key} · {label}</option>)}
            </select>
            {selectedField && !graphPanel && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800" aria-labelledby={`${id}-selected`}>
                    <h4 ref={dialogHeading} tabIndex={-1} id={`${id}-selected`} className="font-semibold">
                        Графа {selectedField[0]} · {selectedField[5]}
                    </h4>
                    {selectedRows.length ? (
                        <div className="mt-2 space-y-2">
                            {selectedRows.map((row, index) => <p key={index} className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{row}</p>)}
                        </div>
                    ) : <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">Для цієї графи немає доступних даних.</p>}
                    {controls && selected === '31' && <div className="mt-3 flex flex-wrap gap-2">
                        <Button type="button" size="sm" variant="outline" disabled={!controls.openInvoice} onClick={controls.openInvoice}>Електронний інвойс</Button>
                        <Button type="button" size="sm" variant="outline" disabled={!description} onClick={openDescription}>Повний опис</Button>
                    </div>}
                    {controls && selected === 'C' && <Button type="button" size="sm" variant="outline" className="mt-2" onClick={controls.openCustomsOffice}>Реквізити митниці</Button>}
                    <Button type="button" variant="ghost" size="sm" className="mt-2" onClick={() => {
                        if (selectionOrigin.current?.isConnected) selectionOrigin.current.focus();
                        else selector.current?.focus();
                    }}><ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" />До вибору графи</Button>
                </div>
            )}
            {graphPanel && selectedField && (
                <MobileWorkspaceSheet
                    open={graphOpen}
                    placement={printFace ? 'responsive' : 'bottom'}
                    onClose={() => closeGraph()}
                    title={`Графа ${selectedField[0]} · ${selectedField[5]}`}
                    footer={<Button type="button" variant="outline" className="min-h-11" onClick={() => closeGraph()}>До бланка</Button>}
                >
                    {selectedItem !== undefined && <p className="mb-2 text-sm font-semibold text-slate-600 dark:text-slate-300">Товар №{selectedItem}</p>}
                    {selectedRows.length ? (
                        <div className="space-y-2">
                            {selectedRows.map((row, index) => <p key={index} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row}</p>)}
                        </div>
                    ) : <p className="text-sm text-slate-600 dark:text-slate-300">Для цієї графи немає доступних даних.</p>}
                    {controls?.openInvoice && selected === '31' && <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => closeGraph(controls.openInvoice)}>
                        Електронний інвойс
                    </Button>}
                    {controls && selected === 'C' && <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={() => closeGraph(controls.openCustomsOffice)}>
                        Реквізити митниці
                    </Button>}
                </MobileWorkspaceSheet>
            )}
            <div className={printFace ? `${styles.paperWrap} ${styles.printPaperWrap}` : styles.paperWrap}>
            {printFace ? <PrintFace data={printFace.data} good={printFace.good} metric={controls ? metric : null}
                rateLoading={!!controls?.rateLoading} select={select} selected={selected} /> : <svg className={styles.paper} viewBox="12 20 858 1200" role="group" aria-label="Бланк першої сторінки митної декларації">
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
                            aria-label={`Графа ${key}: ${label}`} onClick={(event) => select(key, event.currentTarget, event.detail > 0)}
                            onKeyDown={(event) => openByKeyboard(event, key)}>
                            <title>{`Графа ${key} · ${label}`}</title>
                            <rect className={styles.fieldBorder} x={x} y={y} width={width} height={height} />
                            <g clipPath={`url(#${id}-field-${index})`} aria-hidden="true" pointerEvents="none">
                                <text x={x + 4} y={y + 11} className={styles.paperLabel}>{key} {label}</text>
                                {key === '31' && controls ? <foreignObject x={85} y={516} width={423} height={128}>
                                    <div className={styles.descriptionText}>{showItemPicker && <span className={styles.descriptionSpace} />}
                                        {controls.description ?? ''}
                                    </div>
                                </foreignObject> : rows.map((row, line) => <text key={line}
                                    x={x+(key==='30'?15:5)}
                                    y={y+(key==='47'?36:key==='29'?22:27)+line*(key==='29'?11:16)}
                                    className={styles.paperValue}
                                    style={key==='29'&&line===1?{fontSize:'9px'}:key==='30'?{fontSize:'13px'}:undefined}>{row}</text>)}
                            </g>
                        </g>
                    );
                })}
                {controls && <g aria-label={`Митна вартість USD за кг нетто: ${metric}`}>
                    <rect className={styles.metricBorder} x="518" y="675" width="174" height="29" rx="2" />
                    <text x="523" y="685" className={styles.paperLabel}>Митна вартість · USD/кг нетто</text>
                    <text x="523" y="699" className={styles.paperValue}>{controls.rateLoading ? 'Очікуємо курс…' : metric}</text>
                </g>}
                <g className={styles.taxGrid} aria-hidden="true" pointerEvents="none">
                    <path d="M80 763H469 M120 763V904 M233 763V904 M339 763V904 M452 763V904 M80 904H469" />
                    <text x="86" y="761">Вид</text><text x="127" y="761">Основа нарахування</text><text x="239" y="761">Ставка</text><text x="345" y="761">Сума</text>
                </g>
            </svg>}
            {controls && controls.items.length > 0 && <div className={styles.itemActions}>
                <button type="button" aria-label="Електронний інвойс" title={controls.openInvoice ? 'Електронний інвойс' : 'Інвойсу для цього товару немає'} disabled={!controls.openInvoice} onClick={controls.openInvoice}><FileText aria-hidden="true" /></button>
                <button type="button" aria-label="Повний опис графи 31" title="Повний опис графи 31" disabled={!description} onClick={(event) => graphPanel ? select('31',event.currentTarget) : openDescription()}><AlignLeft aria-hidden="true" /></button>
            </div>}
            {showItemPicker && controls && <div className={styles.itemPicker} role="group" aria-label="Товари у графі 31">
                <button type="button" aria-label="Попередній товар" disabled={controls.activeItem === 0} onClick={() => controls.selectItem(controls.activeItem - 1)}><ChevronLeft aria-hidden="true" /></button>
                <label className={styles.itemSelect}><span aria-hidden="true">{controls.activeItem + 1}/{controls.items.length} ▾</span>
                    <select aria-label="Вибрати товар" value={controls.activeItem} onChange={e => controls.selectItem(Number(e.target.value))}>
                        {controls.items.map((item, i) => <option key={i} value={i}>{item.number}. {item.label}</option>)}
                    </select>
                </label>
                <button type="button" aria-label="Наступний товар" disabled={controls.activeItem >= controls.items.length - 1} onClick={() => controls.selectItem(controls.activeItem + 1)}><ChevronRight aria-hidden="true" /></button>
            </div>}
            </div>
            {controls && controls.items.length > 0 && <div className={styles.mobileActions} aria-label="Швидкі дії з товаром">
                {showItemPicker && <div className={styles.mobilePicker}>
                    <button type="button" aria-label="Попередній товар (панель)" disabled={controls.activeItem === 0} onClick={() => controls.selectItem(controls.activeItem - 1)}><ChevronLeft aria-hidden="true" /></button>
                    <select aria-label="Товар у швидкій панелі" value={controls.activeItem} onChange={e => controls.selectItem(Number(e.target.value))}>
                        {controls.items.map((item, i) => <option value={i} key={i}>Товар {item.number} · {i + 1} із {controls.items.length}</option>)}
                    </select>
                    <button type="button" aria-label="Наступний товар (панель)" disabled={controls.activeItem >= controls.items.length - 1} onClick={() => controls.selectItem(controls.activeItem + 1)}><ChevronRight aria-hidden="true" /></button>
                </div>}
                <div className={styles.mobileDocuments}>
                    <button type="button" disabled={!controls.openInvoice} onClick={controls.openInvoice} title={controls.openInvoice ? undefined : 'Інвойсу для цього товару немає'}>Інвойс</button>
                    <button type="button" aria-label="Повний опис (панель)" disabled={!description} onClick={(event) => graphPanel ? select('31',event.currentTarget) : openDescription()}>Повний опис</button>
                </div>
            </div>}
            {controls && <dialog ref={fullDescription} className={styles.descriptionDialog} aria-labelledby={`${id}-description`} onClose={unlockDescription}>
                <section>
                    <header>
                        <h4 id={`${id}-description`}>Повний опис графи 31 · товар {controls.items[controls.activeItem]?.number}</h4>
                        <Button type="button" size="sm" variant="outline" aria-label="Закрити опис" onClick={() => fullDescription.current?.close()}><X aria-hidden="true" className="h-4 w-4" /></Button>
                    </header>
                    <div className={styles.descriptionBody}>{description}</div>
                </section>
            </dialog>}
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
