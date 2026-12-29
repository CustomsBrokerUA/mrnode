import React from 'react';
import Link from 'next/link';
import { Calendar, FileSpreadsheet, LayoutGrid, List, Settings2, Table, Trash2 } from 'lucide-react';
import { MobileWorkspaceSheet } from '@/app/dashboard/mobile/workspace-sheet';
import mobileStyles from '@/app/dashboard/mobile/workspace-mobile.module.css';
import { ArchiveSortControls } from './archive-views/responsive-pilot-view';
import type { SortColumn, SortDirection, ViewMode } from '../types';
import styles from './archive-register.module.css';

type Props = {
    open: boolean; onClose: () => void;
    viewMode: ViewMode; onViewMode: (mode: ViewMode) => void;
    sortColumn: SortColumn | null; sortDirection: SortDirection; onSort: (column: SortColumn) => void;
    groupByDate: boolean; onGroup: () => void;
    exportDisabled: boolean; exportHint?: string; onExport: (event: React.MouseEvent<HTMLButtonElement>) => void;
    periodDisabled: boolean; periodHint?: string; onPeriodDelete: () => void;
    selectedCount: number; selectedDeleteDisabled: boolean; onSelectedDelete: () => void;
};

export default function ArchiveActionsSheet(props: Props) {
    const choices = [
        { mode: 'table', label: 'Таблиця', icon: Table },
        { mode: 'cards', label: 'Картки', icon: LayoutGrid },
        { mode: 'compact', label: 'Компактний', icon: List },
    ] as const;

    return <MobileWorkspaceSheet open={props.open} onClose={props.onClose} title="Дії архіву"
        footer={<button type="button" className={styles.sheetDone} onClick={props.onClose}>Готово</button>}>
        <div className={styles.sheetGroups}>
            <section aria-label="Відображення">
                <h3>Відображення</h3>
                <div className={styles.sheetChoices}>
                    {choices.map(({mode,label,icon:Icon})=><button key={mode} type="button"
                        className={mobileStyles.sheetRow+' '+styles.sheetChoice} aria-pressed={props.viewMode===mode}
                        onClick={()=>props.onViewMode(mode)}><Icon size={18} aria-hidden="true"/> {label}</button>)}
                </div>
            </section>
            <section aria-label="Сортування">
                <h3>Сортування</h3>
                <ArchiveSortControls sortColumn={props.sortColumn} sortDirection={props.sortDirection} onSort={props.onSort}/>
                <button type="button" aria-pressed={props.groupByDate}
                    className={mobileStyles.sheetRow+' '+styles.sheetChoice} onClick={props.onGroup}>
                    <Calendar size={18} aria-hidden="true"/> Групувати по датах
                </button>
            </section>
            <section aria-label="Експорт">
                <h3>Експорт</h3>
                <button type="button" className={mobileStyles.sheetRow} disabled={props.exportDisabled} title={props.exportHint}
                    onClick={event=>{props.onClose(); props.onExport(event);}}>
                    <FileSpreadsheet size={18} aria-hidden="true"/> Експорт в Excel
                </button>
                <Link href="/dashboard/settings?section=appearance&panel=export#export-settings" target="_blank" rel="noopener noreferrer"
                    className={mobileStyles.sheetRow} onClick={props.onClose}>
                    <Settings2 size={18} aria-hidden="true"/> Колонки Excel (нова вкладка)
                </Link>
            </section>
            <section aria-label="Видалення">
                <h3>Видалення</h3>
                {props.selectedCount>0&&<button type="button" className={mobileStyles.sheetRow+' '+styles.danger}
                    disabled={props.selectedDeleteDisabled} onClick={()=>{props.onClose();props.onSelectedDelete();}}>
                    <Trash2 size={18} aria-hidden="true"/> Видалити вибрані ({props.selectedCount})
                </button>}
                <button type="button" className={mobileStyles.sheetRow+' '+styles.danger}
                    disabled={props.periodDisabled} title={props.periodHint} onClick={()=>{props.onClose();props.onPeriodDelete();}}>
                    <Trash2 size={18} aria-hidden="true"/> Видалити за період
                </button>
            </section>
        </div>
    </MobileWorkspaceSheet>;
}
