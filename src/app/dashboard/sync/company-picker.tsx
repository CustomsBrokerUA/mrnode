'use client';

import { useEffect, useState } from 'react';
import { getSyncCompanyOptions } from './company-options';
import styles from './sync-register.module.css';

type CompanyOption = Awaited<ReturnType<typeof getSyncCompanyOptions>>[number];

export function useSyncCompanyOptions() {
    const [options, setOptions] = useState<CompanyOption[] | null>(null);
    useEffect(() => {
        let current = true;
        void getSyncCompanyOptions().then((rows) => { if (current) setOptions(rows); }).catch(() => { if (current) setOptions([]); });
        return () => { current = false; };
    }, []);

    return options;
}

export function SyncCompanyPicker({ companyId, onChange, options, explicitOnly, modern = false }: {
    companyId: string; onChange: (value: string) => void; options: CompanyOption[]; explicitOnly: boolean; modern?: boolean;
}) {
    if (explicitOnly && options.length < 2) {
        const selected = options.find((option) => option.id === companyId);
        return selected ? <p className={modern ? styles.companySingle : "text-sm"}>Компанія: <strong>{selected.name}</strong></p> : null;
    }
    if (options.length < 2 && !companyId) return null;
    return (
        <div className={modern ? styles.companyPicker : "max-w-full space-y-2 rounded-lg border border-slate-200 p-4 dark:border-slate-700"}>
            <label className="block text-sm font-medium" htmlFor="sync-company">Компанія для перегляду синхронізації</label>
            <select
                id="sync-company"
                className="block min-h-10 w-full min-w-0 max-w-md rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-900"
                value={companyId}
                onChange={(event) => onChange(event.target.value)}
            >
                <option value="">{explicitOnly ? "Виберіть компанію" : "Активна компанія (за замовчуванням)"}</option>
                {companyId && !options.some((option) => option.id === companyId)
                    && <option value={companyId}>Вибрана компанія</option>}
                {options.map((option) => <option key={option.id} value={option.id}>{option.name} · {option.edrpou}</option>)}
            </select>
            <p className="text-sm text-slate-500">
                Вибір визначає, для якої компанії показано стан і доступні дії на цій сторінці.
            </p>
        </div>
    );
}
