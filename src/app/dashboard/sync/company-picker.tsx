'use client';

import { useEffect, useState } from 'react';
import { getSyncCompanyOptions } from './company-options';

type CompanyOption = Awaited<ReturnType<typeof getSyncCompanyOptions>>[number];

export function SyncCompanyPicker({ companyId, onChange }: { companyId: string; onChange: (value: string) => void }) {
    const [options, setOptions] = useState<CompanyOption[]>([]);
    useEffect(() => {
        let current = true;
        void getSyncCompanyOptions().then((rows) => { if (current) setOptions(rows); }).catch(() => {});
        return () => { current = false; };
    }, []);

    if (options.length < 2 && !companyId) return null;
    return (
        <div className="max-w-full space-y-2 rounded-lg border border-slate-200 p-4 dark:border-slate-700">
            <label className="block text-sm font-medium" htmlFor="sync-company">Компанія для перегляду синхронізації</label>
            <select
                id="sync-company"
                className="block min-h-10 w-full min-w-0 max-w-md rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-900"
                value={companyId}
                onChange={(event) => onChange(event.target.value)}
            >
                <option value="">Активна компанія (за замовчуванням)</option>
                {companyId && !options.some((option) => option.id === companyId)
                    && <option value={companyId}>Вибрана компанія</option>}
                {options.map((option) => <option key={option.id} value={option.id}>{option.name} · {option.edrpou}</option>)}
            </select>
            <p className="text-sm text-slate-500">
                Вибір змінює лише стан і журнал на цій сторінці, а не активну компанію.
            </p>
        </div>
    );
}
