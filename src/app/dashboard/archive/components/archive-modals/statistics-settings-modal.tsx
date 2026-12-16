'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui';
import { X } from 'lucide-react';
import { DEFAULT_STATS_SETTINGS } from '../../constants';

interface StatisticsSettingsModalProps {
    isOpen: boolean;
    onClose: () => void;
    statsSettings: { [key: string]: boolean };
    isReady: boolean;
    isLoading: boolean;
    isPersistent: boolean;
    onLoad: () => Promise<{ ok: true } | { ok: false; error: string }>;
    onSettingsChange: (settings: { [key: string]: boolean }) => Promise<{ ok: true } | { ok: false; error: string }>;
}

/**
 * Модальне вікно для налаштування відображення статистики.
 * Дозволяє вибрати, які метрики показувати в статистичній панелі.
 */
export default function StatisticsSettingsModal(props: StatisticsSettingsModalProps) {
    return props.isOpen ? <StatisticsSettingsPanel {...props} /> : null;
}

function StatisticsSettingsPanel({
    onClose,
    statsSettings,
    isReady,
    isLoading,
    isPersistent,
    onLoad,
    onSettingsChange
}: StatisticsSettingsModalProps) {
    const [draft, setDraft] = useState<Record<string, boolean> | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    const close = () => { if (!pending) onClose(); };
    const save = async () => {
        if (!draft || pending) return;
        setPending(true);
        setError('');
        try {
            const result = await onSettingsChange(draft);
            if (result.ok) onClose();
            else setError(result.error);
        } catch {
            setError('Не вдалося зберегти налаштування. Спробуйте ще раз.');
        } finally {
            setPending(false);
        }
    };
    const retry = async () => {
        setPending(true);
        setError('');
        try {
            const result = await onLoad();
            if (!result.ok) setError(result.error);
        } catch {
            setError('Не вдалося завантажити налаштування.');
        } finally {
            setPending(false);
        }
    };

    const settingsLabels: { [key: string]: string } = {
        total: 'Всього декларацій',
        customsValue: 'Митна вартість',
        invoiceValue: 'Фактурна вартість',
        totalItems: 'Загальна кількість товарів',
        topConsignors: 'Топ-10 відправників',
        topConsignees: 'Топ-10 отримувачів',
        topRepresentatives: 'Топ-10 декларантів/представників',
        topCarriers: 'Топ-10 перевізників',
        topBanks: 'Топ-10 банків',
        topContractHolders: 'Топ-10 контрактотримачів',
        topHSCodes: 'Топ-10 кодів УКТЗЕД',
        topDeclarationTypes: 'Топ-10 типів декларацій',
        topCustomsOffices: 'Топ-10 митниць',
    };

    return (
        <div 
            className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 md:p-10 animate-in fade-in duration-200"
            onClick={close}
        >
            <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm" onClick={close} />
            <div 
                className="relative bg-white rounded-lg shadow-xl max-w-md w-full max-h-[90vh] overflow-hidden flex flex-col animate-in zoom-in-95 slide-in-from-bottom-4 duration-300"
                role="dialog" aria-modal="true" aria-label="Налаштування статистики"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="p-6 border-b border-slate-200 flex items-center justify-between">
                    <div>
                        <h2 className="text-xl font-bold text-slate-900">
                            Налаштування статистики
                        </h2>
                        <p className="text-sm text-slate-500 mt-1">
                            Вибір змінює лише ваші картки, а не розрахунки чи налаштування компаній.
                        </p>
                    </div>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={close}
                        disabled={pending}
                        className="gap-1"
                    >
                        <X className="w-4 h-4" />
                        Закрити
                    </Button>
                </div>
                
                <div className="flex-1 overflow-y-auto p-6">
                    <div className="space-y-4">
                        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
                        {isLoading && <p role="status">Завантажуємо налаштування карток…</p>}
                        {isReady && !isPersistent && <p className="text-sm text-slate-500">У демо зміни діють до закриття сторінки.</p>}
                        {!isReady && !isLoading && <Button variant="outline" onClick={retry} disabled={pending}>Завантажити налаштування</Button>}
                        {isReady && <div className="space-y-3">
                            {Object.keys(DEFAULT_STATS_SETTINGS).map((key) => (
                                <label key={key} className="flex items-center gap-3 cursor-pointer">
                                    <input
                                        type="checkbox"
                                        checked={(draft ?? statsSettings)[key]}
                                        disabled={pending}
                                        onChange={(e) => { const checked = e.target.checked; setDraft(current => ({ ...(current ?? statsSettings), [key]: checked })); }}
                                        className="w-4 h-4 text-brand-blue border-slate-300 rounded focus:ring-brand-blue"
                                    />
                                    <span className="text-sm font-medium text-slate-900">
                                        {settingsLabels[key] || key}
                                    </span>
                                </label>
                            ))}
                        </div>}
                    </div>
                </div>
                
                <div className="p-4 sm:p-6 border-t border-slate-200 flex flex-wrap items-center justify-end gap-3">
                    <Button
                        variant="outline"
                        onClick={close}
                        disabled={pending}
                    >
                        Скасувати
                    </Button>
                    <Button onClick={save} disabled={!isReady || !draft || pending}>Зберегти</Button>
                </div>
            </div>
        </div>
    );
}
