'use client';

import Link from 'next/link';
import React, { useEffect, useId, useRef, useState } from 'react';
import { FileSpreadsheet, X } from 'lucide-react';
import { Button } from '@/components/ui';

type Counts = { found: number; ready: number; skipped: number; selection?: string };

const labels = {
    currency: 'Валюта',
    customsOffice: 'Митниця',
    declarationType: 'Тип МД',
    consignor: 'Відправник',
    consignee: 'Одержувач',
    representative: 'Представник',
    carrier: 'Перевізник',
    bank: 'Банк',
    contractHolder: 'Контрактотримач',
    hsCode: 'Код товару',
    searchTerm: 'Пошук',
};

function displayDay(date: string) {
    return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date.split('-').reverse().join('.') : date;
}

export default function ExcelExportPreview({ query, onClose, onDownload }: {
    query: string;
    onClose: () => void;
    onDownload: (counts: Counts) => void;
}) {
    const dialog = useRef<HTMLDialogElement>(null);
    const titleId = useId();
    const [counts, setCounts] = useState<Counts | null>(null);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const params = new URLSearchParams(query);
    const from = params.get('dateFrom');
    const to = params.get('dateTo');
    const period = from && to ? `${displayDay(from)} – ${displayDay(to)}`
        : from ? `з ${displayDay(from)}` : to ? `до ${displayDay(to)}` : 'за весь період';
    const filters = Object.entries(labels).flatMap(([key, label]) => {
        const value = params.get(key)?.trim();
        return value ? [`${label}: ${value}`] : [];
    });

    useEffect(() => {
        const element = dialog.current;
        element?.showModal();
        return () => { element?.close(); };
    }, []);

    useEffect(() => {
        const controller = new AbortController();
        const preview = new URLSearchParams(query);
        preview.set('preview', '1');

        async function loadCounts() {
            try {
                const response = await fetch(`/api/archive/export-extended?${preview}`, {
                    cache: 'no-store',
                    signal: controller.signal,
                });
                if (!response.ok) throw new Error('Preview unavailable');
                const result: Counts = await response.json();
                if (!controller.signal.aborted) setCounts(result);
            } catch {
                if (!controller.signal.aborted) setError(true);
            }
        }

        void loadCounts();
        return () => controller.abort();
    }, [query, attempt]);

    return (
        <dialog
            ref={dialog}
            aria-labelledby={titleId}
            onCancel={event => { event.preventDefault(); onClose(); }}
            className="fixed inset-0 z-[65] m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-950/50"
        >
            <div className="space-y-4 p-4 sm:p-6">
                <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-emerald-50 text-emerald-700"><FileSpreadsheet aria-hidden="true" className="size-5" /></span>
                        <div>
                            <h2 id={titleId} className="text-lg font-semibold">Перед експортом в Excel</h2>
                            <p className="text-sm text-slate-600">Перевірте, які декларації увійдуть у файл.</p>
                        </div>
                    </div>
                    <button type="button" autoFocus onClick={onClose} aria-label="Закрити" className="grid size-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600"><X aria-hidden="true" className="size-5" /></button>
                </div>
                <div className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm [overflow-wrap:anywhere]">
                    <p className="font-medium">Період: {period}</p>
                    <p className="text-slate-600">{filters.join(' · ') || 'Без додаткових фільтрів'}</p>
                </div>
                <Link href="/dashboard/settings?section=appearance&panel=export#export-settings" target="_blank" rel="noopener noreferrer"
                    className="inline-flex min-h-11 items-center text-sm font-semibold text-brand-blue underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-brand-teal">
                    Колонки для наступних експортів (нова вкладка)
                </Link>
                {error ? (
                    <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">Не вдалося порахувати декларації. Спробуйте ще раз.</p>
                ) : !counts ? (
                    <p role="status" className="text-sm text-slate-600">Рахуємо декларації за вибраними фільтрами…</p>
                ) : counts.found === 0 ? (
                    <p role="status" className="rounded-lg bg-slate-100 p-3 text-sm text-slate-700">Нічого не знайдено. Змініть період або фільтри в архіві.</p>
                ) : (
                    <>
                        <div className={counts.skipped > 0 ? 'grid grid-cols-2 gap-2' : ''}>
                            {counts.skipped > 0 && (
                                <div className="rounded-lg border border-slate-200 p-3 text-sm text-slate-600"><strong className="block text-xl text-slate-900">{counts.found.toLocaleString('uk-UA')}</strong>МД знайдено</div>
                            )}
                            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900"><strong className="block text-xl">{counts.ready.toLocaleString('uk-UA')}</strong>МД буде у файлі</div>
                        </div>
                        {counts.skipped > 0 && (
                            <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                                МД без доступних деталей: {counts.skipped.toLocaleString('uk-UA')}. У файл вони не потраплять, але залишаться в архіві.
                            </p>
                        )}
                        {counts.ready > 0 && <p className="text-sm text-slate-600">Один рядок Excel відповідає одній товарній позиції. Декларація з кількома товарами займає кілька рядків.</p>}
                    </>
                )}
            </div>
            <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 sm:px-6">
                <Button type="button" variant="outline" onClick={onClose}>До архіву</Button>
                {error && <Button type="button" onClick={() => { setError(false); setAttempt(value => value + 1); }}>Повторити</Button>}
                {!error && counts && counts.ready > 0 && <Button type="button" onClick={() => onDownload(counts)}>Завантажити XLSX</Button>}
            </div>
        </dialog>
    );
}
