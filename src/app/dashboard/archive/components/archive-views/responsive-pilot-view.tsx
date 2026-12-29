'use client';

import React from 'react';
import Link from 'next/link';
import { Trash2 } from 'lucide-react';
import type { DeclarationWithRawData, SortColumn, SortDirection, ViewMode } from '../../types';
import { getMDNumber } from '../../utils';
import { customsWallClockCache } from '@/lib/customs-event-times';
import styles from './responsive-pilot-view.module.css';

type Props = {
    viewMode: ViewMode;
    docs: DeclarationWithRawData[];
    groups: Array<{ group: string; label: string; docs: DeclarationWithRawData[] }> | null;
    selectedIds: Set<string>;
    selectAllRef: React.RefObject<HTMLInputElement | null>;
    allSelected: boolean;
    selectAll: (checked: boolean) => void;
    selectOne: (id: string, checked: boolean) => void;
    sortColumn: SortColumn | null;
    sortDirection: SortDirection;
    onSort: (column: SortColumn) => void;
    onDelete: (id: string, number: string) => void;
    onOpenDetails?: (id: string) => void;
    isDeleting: boolean;
    canDelete?: (id: string) => boolean;
    hideSortControls?: boolean;
};

const number = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('uk-UA', {
    timeZone: 'UTC', dateStyle: 'short', timeStyle: 'medium',
});
const day = new Intl.DateTimeFormat('uk-UA', { timeZone: 'UTC', dateStyle: 'short' });
const columns = [
    ['registeredDate', 'Дата МД'], ['mdNumber', 'Номер МД'], ['type', 'Тип'],
    ['consignor', 'Відправник'], ['consignee', 'Отримувач'],
    ['invoiceValue', 'Фактурна вартість'], ['goodsCount', 'Кількість товарів'],
] as const;

export function ArchiveSortControls({sortColumn,sortDirection,onSort}: Pick<Props,'sortColumn'|'sortDirection'|'onSort'>) {
    const sort=columns.some(([key])=>key===sortColumn)?sortColumn!:'registeredDate';
    return <div className={styles.sort}>
        <label>
            <span className="sr-only">Поле сортування</span>
            <select value={sort} onChange={event=>onSort(event.currentTarget.value as SortColumn)}>
                {columns.map(([key,label])=><option key={key} value={key}>{label}</option>)}
            </select>
        </label>
        <button type="button" aria-label="Змінити напрямок сортування" onClick={()=>onSort(sort)}>
            {sortColumn && sortDirection==='asc'?'↑':'↓'}
        </button>
    </div>;
}

export function pilotArchiveRow(doc: DeclarationWithRawData) {
    const raw = doc.rawData;
    const summary = doc.summary;
    const cached = summary?.registeredDate ? new Date(summary.registeredDate) : null;
    const registered = cached && Number.isFinite(cached.getTime()) ? cached : customsWallClockCache(raw?.ccd_registered);
    const archiveDay = new Date(doc.date);
    const md = getMDNumber(raw, doc.mrn);
    return {
        md: md === '---' ? (doc.customsId || md) : md,
        registered: registered ? date.format(registered) :
            Number.isFinite(archiveDay.getTime()) ? day.format(archiveDay) : '—',
        type: summary?.declarationType || raw?.ccd_type || [raw?.ccd_01_01, raw?.ccd_01_02, raw?.ccd_01_03].filter(Boolean).join(' ') || '—',
        sender: summary?.senderName || '—',
        recipient: summary?.recipientName || '—',
        invoice: typeof summary?.invoiceValue === 'number' && Number.isFinite(summary.invoiceValue)
            ? [number.format(summary.invoiceValue), summary.invoiceCurrency].filter(Boolean).join(' ') : '—',
        goods: summary?.totalItems ?? null,
    };
}

export default function ResponsivePilotView(props: Props) {
    const { docs, groups, selectedIds, selectOne, onDelete, isDeleting, canDelete } = props;
    const entries = groups ?? [{ group: 'all', label: '', docs }];
    const selected = (doc: DeclarationWithRawData, md: string) => (
        <label className={styles.rowCheck}><input type="checkbox" checked={selectedIds.has(doc.id)} aria-label={`Вибрати ${md}`}
            onChange={event => selectOne(doc.id, event.currentTarget.checked)} /></label>
    );
    const actions = (doc: DeclarationWithRawData, md: string) => (
        <div className={styles.actions}>
            <Link href={`/dashboard/archive/${encodeURIComponent(doc.id)}`} prefetch={false} onNavigate={() => props.onOpenDetails?.(doc.id)}>Деталі</Link>
            <button type="button" onClick={() => onDelete(doc.id, md)} disabled={isDeleting || (canDelete ? !canDelete(doc.id) : false)}
                aria-label={`Видалити ${md}`} title="Видалити">
                <Trash2 size={16} aria-hidden="true" />
            </button>
        </div>
    );
    const labelled = (label: string, value: React.ReactNode) => (
        <span className={styles.labelled}><small>{label}</small>{value}</span>
    );
    return (
        <section className={styles.archive} aria-label="Список декларацій">
            <div className={styles.toolbar}>
                <label className={styles.selectAll}>
                    <input ref={props.selectAllRef} type="checkbox" checked={props.allSelected} disabled={!docs.length}
                        onChange={event => props.selectAll(event.currentTarget.checked)} />
                    Вибрати всі на сторінці
                </label>
                {!props.hideSortControls && <ArchiveSortControls sortColumn={props.sortColumn} sortDirection={props.sortDirection} onSort={props.onSort}/>}
            </div>
            {!docs.length ? <p className={styles.empty}>Немає декларацій за поточними умовами.</p> : <>
                {props.viewMode === 'table' && <table className={styles.table}>
                    <thead><tr>
                        <th className={styles.checkHead} scope="col"><span className="sr-only">Вибір</span></th>
                        <th scope="col">Номер МД</th>
                        <th scope="col" className={styles.wide}>Дата і тип</th>
                        <th scope="col">Сторони</th>
                        <th scope="col">Фактурна вартість</th>
                        <th scope="col" className={styles.actionsHead}>Дії</th>
                    </tr></thead>
                    {entries.map(entry => <tbody key={entry.group}>
                        {entry.label && <tr><th colSpan={6} scope="rowgroup" className={styles.group}>{entry.label}</th></tr>}
                        {entry.docs.map(doc => {
                            const row = pilotArchiveRow(doc);
                            return <tr key={doc.id}>
                                <td>{selected(doc, row.md)}</td>
                                <th scope="row">
                                    <Link className={styles.md} href={`/dashboard/archive/${encodeURIComponent(doc.id)}`} prefetch={false} onNavigate={() => props.onOpenDetails?.(doc.id)}>{row.md}</Link>
                                    <div className={styles.narrow}>{labelled('Дата і тип', `${row.registered} · ${row.type}`)}</div>
                                </th>
                                <td className={styles.wide}>{row.registered}<br />{row.type}</td>
                                <td>{labelled('Відправник', row.sender)}{labelled('Отримувач', row.recipient)}</td>
                                <td className={styles.money}>{row.invoice}{row.goods !== null && labelled('Товарів', row.goods)}</td>
                                <td>{actions(doc, row.md)}</td>
                            </tr>;
                        })}
                    </tbody>)}
                </table>}
                <div className={props.viewMode === 'table' ? styles.mobileCards : props.viewMode === 'compact' ? styles.compact : styles.cards}>
                    {entries.map(entry => <section key={entry.group} className={styles.cardGroup} aria-label={entry.label || undefined}>
                        {entry.label && <h3 className={styles.group}>{entry.label}</h3>}
                        {entry.docs.map(doc => {
                            const row = pilotArchiveRow(doc);
                            return <article key={doc.id} className={styles.card}>
                                <div className={styles.cardHead}>
                                    {selected(doc, row.md)}
                                    <Link className={styles.md} href={`/dashboard/archive/${encodeURIComponent(doc.id)}`} prefetch={false} onNavigate={() => props.onOpenDetails?.(doc.id)}>{row.md}</Link>
                                </div>
                                <div className={styles.metadata}>
                                    {labelled('Дата і тип', `${row.registered} · ${row.type}`)}
                                    {labelled('Фактурна вартість', <>{row.invoice}{row.goods !== null && <span className={styles.goods}>Товарів · {row.goods}</span>}</>)}
                                    {labelled('Відправник', row.sender)}{labelled('Отримувач', row.recipient)}
                                </div>
                                {actions(doc, row.md)}
                            </article>;
                        })}
                    </section>)}
                </div>
            </>}
        </section>
    );
}
