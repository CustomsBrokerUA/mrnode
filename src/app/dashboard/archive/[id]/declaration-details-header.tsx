'use client';

import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui';
import { DownloadDeclarationPdf } from './download-pdf';
import styles from './details-register.module.css';

export type DetailsView = 'form' | 'structured' | 'protocol' | 'json' | 'raw';
type EventTimes = { registered: string | null; cleared: string | null };
type Props = {
    mrn: string | null;
    declarationId: string;
    active: DetailsView;
    onSelect: (view: DetailsView) => void;
    onBack: () => void;
    times: EventTimes | null;
    canPdf: boolean;
    prominentPdf: boolean;
};

const views: ReadonlyArray<{ id: DetailsView; title: string }> = [
    { id: 'form', title: 'Бланк МД' },
    { id: 'structured', title: 'ТАБЛИЦЯ ГРАФ' },
    { id: 'protocol', title: 'ІСТОРІЯ СТАТУСІВ' },
];
const technical: ReadonlyArray<{ id: DetailsView; title: string }> = [
    { id: 'json', title: 'JSON (DEBUG)' },
    { id: 'raw', title: 'XML' },
];

function ViewGroup({ label, choices, active, onSelect }: {
    label: string;
    choices: typeof views;
    active: DetailsView;
    onSelect: Props['onSelect'];
}) {
    return <div className={styles.viewGroup} role="group" aria-label={label}>
        <span aria-hidden="true" className={styles.groupLabel}>{label}</span>
        <div className={styles.choices}>
            {choices.map(({ id, title }) => <button key={id} type="button" className={styles.choice}
                aria-pressed={active === id} onClick={() => onSelect(id)}>{title}</button>)}
        </div>
    </div>;
}

export function DeclarationDetailsHeader({ mrn, declarationId, active, onSelect, onBack, times, canPdf, prominentPdf }: Props) {
    return <header className={styles.header}>
        <div className={styles.headingRow}>
            <Button type="button" variant="ghost" aria-label="До архіву" className={styles.back} onClick={onBack}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </Button>
            <div className={styles.heading}>
                <p className={styles.kicker}>Робочий реєстр / Архів</p>
                <h1>{active === 'form' ? 'Бланк МД' : 'Митна декларація'}</h1>
                {mrn && <p className={styles.mrn}>{mrn}</p>}
            </div>
            {canPdf && <div className={styles.pdf}><DownloadDeclarationPdf id={declarationId} prominent={prominentPdf} /></div>}
        </div>
        {times && (times.registered || times.cleared) && <dl className={styles.events} aria-label="Час подій митниці за Києвом">
            {times.registered && <div><dt>Зареєстровано</dt><dd>{times.registered}</dd></div>}
            {times.cleared && <div><dt>Оформлено</dt><dd>{times.cleared}</dd></div>}
        </dl>}
        <div className={styles.nav}>
            <ViewGroup label="Перегляд декларації" choices={views} active={active} onSelect={onSelect} />
            <ViewGroup label="Технічні формати" choices={technical} active={active} onSelect={onSelect} />
        </div>
    </header>;
}
