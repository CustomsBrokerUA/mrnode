'use client';

import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';
import type { MappedInvoicePosition } from '@/lib/xml-mapper';
import { lockDialogBackground } from '@/lib/dialog-scroll-lock';
import styles from './mobile-invoice.module.css';

type Entry = readonly [string, string | number | null | undefined];
const asText = (value: Entry[1]) => typeof value === 'number' ? value.toLocaleString('uk-UA') : value || '—';

function Fields({ entries }: { entries: readonly Entry[] }) {
    return <dl className={styles.fields}>{entries.map(([label, value], i) =>
        <div key={i}><dt>{label}</dt><dd>{asText(value)}</dd></div>
    )}</dl>;
}

export function MobileInvoice({ number, positions, onClose }: {
    number: number;
    positions: readonly MappedInvoicePosition[];
    onClose: () => void;
}) {
    const ref = useRef<HTMLDialogElement>(null);
    const id = useId();
    useEffect(() => {
        const dialog = ref.current;
        if (!dialog) return;
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const release = lockDialogBackground();
        dialog.showModal();
        return () => {
            if (dialog.open) dialog.close();
            release();
            opener?.focus({ preventScroll: true });
        };
    }, []);

    return (
        <dialog ref={ref} className={styles.sheet} aria-labelledby={id}
            onCancel={event => { event.preventDefault(); onClose(); }}
            onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
            <div className={styles.frame}>
                <header className={styles.header}>
                    <div><h2 id={id}>Електронний інвойс · товар №{number}</h2><p>Рядків: {positions.length}</p></div>
                    <button type="button" className={styles.close} aria-label="Закрити інвойс" onClick={onClose} autoFocus>
                        <X aria-hidden="true" className="h-5 w-5" />
                    </button>
                </header>
                <div className={styles.body}>
                    {!positions.length && <p>Для вибраного товару інвойс відсутній.</p>}
                    {positions.map((spec, i) => (
                        <details className={styles.row} key={i} open={positions.length === 1 ? true : undefined}>
                            <summary><strong>{spec.name && spec.name !== '---' ? spec.name : `Позиція ${i + 1}`}</strong>
                                <small>Поз. {spec.pos || i + 1} · Артикул {asText(spec.article)}</small>
                            </summary>
                            <Fields entries={[
                                ['Кількість', spec.qty], ['Од. вим.', spec.unit],
                                ['Кількість 2', spec.qty2], ['Од. вим. 2', spec.unit2],
                                ['Ціна', spec.price], ['Сума (валюта)', spec.sumCur], ['Сума (грн)', spec.sumUah],
                                ['Брутто (кг)', spec.weightGross], ['Нетто (кг)', spec.weightNet],
                                ['Упаковка', spec.packaging], ['Торгова марка', spec.trademark],
                                ['Виробник', spec.producerName], ['Країна виробника', spec.producerCountry],
                            ]} />
                            {spec.details?.length > 0 && <>
                                <h3>Додаткові характеристики</h3>
                                <Fields entries={spec.details.map(detail => [detail.code, detail.value] as const)} />
                            </>}
                            {spec.prevDeclarations?.length > 0 && <>
                                <h3>Попередні декларації</h3>
                                {spec.prevDeclarations.map((prev, j) =>
                                    <Fields key={j} entries={[
                                        ['МД', prev.mrn], ['Товар №', prev.goodsNum], ['Поз.', prev.pos],
                                        ['Брутто (кг)', prev.weightGross], ['Нетто (кг)', prev.weightNet],
                                        ['Кількість', prev.qty], ['Од. вим.', prev.unit],
                                    ]} />)}
                            </>}
                        </details>
                    ))}
                </div>
            </div>
        </dialog>
    );
}
