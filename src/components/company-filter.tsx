'use client';

import { useState, useEffect, useRef, useId, useSyncExternalStore } from 'react';
import { Building2, Check, ChevronDown, X } from 'lucide-react';
import { getUserCompanies } from '@/actions/companies';
import { Button } from '@/components/ui';
import { createPortal } from 'react-dom';
import { lockDialogBackground } from '@/lib/dialog-scroll-lock';

const narrowQuery = '(max-width: 767px)';
const subscribe = (callback: () => void) => {
    const media = window.matchMedia(narrowQuery);
    media.addEventListener('change', callback);
    return () => media.removeEventListener('change', callback);
};
const getNarrow = () => window.matchMedia(narrowQuery).matches;
const getServerNarrow = () => false;


interface Company {
    id: string;
    name: string;
    edrpou: string;
    role?: string;
}

interface CompanyFilterProps {
    onFilterChange: (companyIds: string[], unavailable?: boolean) => void;
    activeCompanyId: string;
    independentSelection?: boolean;
    enableMobileSheet?: boolean;
    waitForCompanyList?: boolean;
    storageKey?: string;
    initialCompanyIds?: readonly string[];
    onCompaniesLoaded?: (companies: Company[]) => void;
}

export default function CompanyFilter({ onFilterChange, activeCompanyId, independentSelection = false, enableMobileSheet = false, waitForCompanyList = false, storageKey = 'companyFilter', initialCompanyIds, onCompaniesLoaded }: CompanyFilterProps) {
    const [companies, setCompanies] = useState<Company[]>([]);
    const [companiesLoaded, setCompaniesLoaded] = useState(false);
    const [selectedCompanyIds, setSelectedCompanyIds] = useState<string[]>([]);
    const [isOpen, setIsOpen] = useState(false);
    const [filterMode, setFilterMode] = useState<'active' | 'selected' | 'all' | 'unavailable'>('active');
    const dropdownRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef<HTMLButtonElement>(null);
    const id = useId();
    const narrow = useSyncExternalStore(subscribe, getNarrow, getServerNarrow);
    const useSheet = enableMobileSheet && narrow;
    const notify = useRef(onFilterChange);
    const notifyCompanies = useRef(onCompaniesLoaded);
    const lastEmitted = useRef<string | null>(null);
    useEffect(() => { notify.current = onFilterChange; }, [onFilterChange]);
    useEffect(() => { notifyCompanies.current = onCompaniesLoaded; }, [onCompaniesLoaded]);
    const effectiveSelected = filterMode === 'active' ? (activeCompanyId ? [activeCompanyId] : [])
        : filterMode === 'all' ? companies.map(company => company.id) : selectedCompanyIds;


    useEffect(() => {
        let mounted = true;
        getUserCompanies(false).then(result => {
            if (!mounted || !result.success || !result.companies) return;
            const available = result.companies.filter(company => !independentSelection || company.isActive !== false).map(({ id, name, edrpou, role }) => ({ id, name, edrpou, role }));
            setCompanies(available);
            notifyCompanies.current?.(available);
            if (initialCompanyIds?.length) {
                const allowed = new Set(available.map(company => company.id));
                const valid = initialCompanyIds.every(id => allowed.has(id));
                setSelectedCompanyIds(valid ? [...initialCompanyIds] : []);
                setFilterMode(valid ? 'selected' : 'unavailable');
                setCompaniesLoaded(true);
                return;
            }
            try {
                const stored = JSON.parse(localStorage.getItem(storageKey) || 'null');
                if (stored?.mode === 'all') {
                    setFilterMode('all');
                    setSelectedCompanyIds(available.map(company => company.id));
                } else if (stored?.mode === 'selected' && Array.isArray(stored.selectedCompanyIds)) {
                    const ids = available.filter(company => stored.selectedCompanyIds.includes(company.id)).map(company => company.id);
                    if (ids.length && (!independentSelection || ids.length === stored.selectedCompanyIds.length)) {
                        setSelectedCompanyIds(ids);
                        setFilterMode('selected');
                    }
                }
            } catch {
                // Storage can be unavailable; the active company is the default.
            }
            setCompaniesLoaded(true);
        }).catch(() => {});
        return () => { mounted = false; };
    }, [storageKey, initialCompanyIds, independentSelection]);

    useEffect(() => {
        if (!isOpen || useSheet) return;
        const outside = (event: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) setIsOpen(false);
        };
        document.addEventListener('mousedown', outside);
        return () => document.removeEventListener('mousedown', outside);
    }, [isOpen, useSheet]);

    useEffect(() => {
        if (!isOpen || !useSheet) return;
        const opener = dropdownRef.current?.querySelector('button');
        const unlock = lockDialogBackground();
        closeRef.current?.focus({ preventScroll: true });
        return () => {
            unlock();
            opener?.focus({ preventScroll: true });
        };
    }, [isOpen, useSheet]);

    useEffect(() => {
        if ((waitForCompanyList || initialCompanyIds?.length) && !companiesLoaded) return;
        const selected = filterMode === 'all' ? companies.map(company => company.id) :
            filterMode === 'selected' ? selectedCompanyIds : [];
        const allowed = new Set(companies.map(company => company.id));
        const valid = selected.filter(value => allowed.has(value));
        const next = filterMode === 'unavailable' ? [] : companiesLoaded && companies.length === 1 ? [companies[0].id]
            : valid.length ? valid : activeCompanyId ? [activeCompanyId] : [];
        const unavailable = filterMode === 'unavailable';
        const key = JSON.stringify(independentSelection ? [next, unavailable] : next);
        if (lastEmitted.current === key) return;
        lastEmitted.current = key;
        if (independentSelection) notify.current(next, unavailable);
        else notify.current(next);
    }, [activeCompanyId, companies, companiesLoaded, filterMode, selectedCompanyIds, waitForCompanyList, initialCompanyIds, independentSelection]);

    const saveFilterToStorage = (ids: string[], mode: 'active' | 'selected' | 'all') => {
        try {
            localStorage.setItem(storageKey, JSON.stringify({
                selectedCompanyIds: ids,
                mode
            }));
        } catch (error) {
            console.error('Error saving filter to storage:', error);
        }
    };

    const handleToggleCompany = (companyId: string) => {
        const newSelected = effectiveSelected.includes(companyId)
            ? effectiveSelected.filter(id => id !== companyId)
            : [...effectiveSelected, companyId];
        if (!newSelected.length) {
            if (independentSelection) handleClear();
            else handleSelectActive();
            return;
        }
        setSelectedCompanyIds(newSelected);
        setFilterMode('selected');
        saveFilterToStorage(newSelected, 'selected');
    };

    const handleSelectAll = () => {
        const allIds = companies.map(c => c.id);
        setSelectedCompanyIds(allIds);
        setFilterMode('all');
        saveFilterToStorage(allIds, 'all');
    };

    const handleSelectActive = () => {
        setSelectedCompanyIds([activeCompanyId]);
        setFilterMode('active');
        saveFilterToStorage([activeCompanyId], 'active');
    };

    const handleClear = () => {
        setSelectedCompanyIds([]);
        setFilterMode('active');
        saveFilterToStorage([], 'active');
    };

    const getFilterLabel = () => {
        if (filterMode === 'active') {
            const activeCompany = companies.find(c => c.id === activeCompanyId);
            return independentSelection ? 'Обрати компанії' : activeCompany?.name || 'Активна компанія';
        } else if (filterMode === 'all') {
            return `Всі компанії (${companies.length})`;
        } else {
            return `Вибрано: ${selectedCompanyIds.length}`;
        }
    };

    if (companies.length <= 1) {
        // Don't show filter if user has only one company
        return null;
    }

    const panel = (
        <div ref={panelRef} id={`${id}-panel`} role={useSheet ? 'dialog' : undefined}
            aria-modal={useSheet ? true : undefined} aria-labelledby={`${id}-title`}
            className={useSheet
                ? 'absolute inset-x-0 bottom-0 flex max-h-[85dvh] min-w-0 flex-col rounded-t-2xl border-t border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900'
                : 'absolute right-0 z-50 mt-2 w-80 rounded-lg border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900'}
            onKeyDown={event => {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    setIsOpen(false);
                    if (!useSheet) dropdownRef.current?.querySelector('button')?.focus();
                }
                if (event.key !== 'Tab' || !useSheet) return;
                const buttons = panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])');
                const first = buttons?.[0], last = buttons && buttons[buttons.length - 1];
                if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
                if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
            }}>
            {/* Header */}
            <div className="shrink-0 p-3 border-b border-slate-200 dark:border-slate-800">
                <div className="flex items-center justify-between mb-2">
                    <h3 id={`${id}-title`} className="font-semibold text-slate-900 dark:text-white">
                        Фільтр компаній
                    </h3>
                    <button
                        type="button"
                        ref={closeRef}
                        aria-label="Закрити вибір компаній"
                        onClick={() => setIsOpen(false)}
                        className={useSheet ? 'grid h-11 w-11 place-items-center rounded hover:bg-slate-100 dark:hover:bg-slate-800' : 'rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800'}
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>
                <div className="flex flex-wrap gap-2">
                    {!independentSelection && <button
                        type="button"
                        onClick={handleSelectActive}
                        aria-pressed={filterMode === 'active'}
                        className={`px-2 py-1 text-xs rounded ${useSheet ? 'min-h-11' : ''} ${filterMode === 'active'
                                ? 'bg-brand-teal text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                            }`}
                    >
                        Тільки активна
                    </button>}
                    <button
                        type="button"
                        onClick={handleSelectAll}
                        aria-pressed={filterMode === 'all'}
                        className={`px-2 py-1 text-xs rounded ${useSheet ? 'min-h-11' : ''} ${filterMode === 'all'
                                ? 'bg-brand-teal text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                            }`}
                    >
                        Всі
                    </button>
                    {(filterMode === 'selected' || (independentSelection && filterMode === 'all')) && (
                        <button
                            type="button"
                            onClick={handleClear}
                            className={`px-2 py-1 text-xs rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 ${useSheet ? 'min-h-11' : ''}`}
                        >
                            Скинути
                        </button>
                    )}
                </div>
            </div>

            {/* Company List */}
            <div className={useSheet ? 'min-h-0 overflow-y-auto overscroll-contain p-2' : 'max-h-80 overflow-y-auto p-2'}>
                {companies.map((company) => {
                    const isSelected = effectiveSelected.includes(company.id);
                    const isActive = !independentSelection && company.id === activeCompanyId;

                    return (
                        <button
                            key={company.id}
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() => handleToggleCompany(company.id)}
                            className={`w-full flex items-center gap-3 p-2 rounded-lg transition-colors ${useSheet ? 'min-h-12' : ''} ${isSelected
                                    ? 'bg-brand-teal/10 dark:bg-brand-teal/20'
                                    : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                                }`}
                        >
                            <div className={`w-5 h-5 rounded border-2 flex items-center justify-center flex-shrink-0 ${isSelected
                                    ? 'border-brand-teal bg-brand-teal'
                                    : 'border-slate-300 dark:border-slate-600'
                                }`}>
                                {isSelected && <Check className="w-3 h-3 text-white" />}
                            </div>
                            <div className="flex-1 text-left min-w-0">
                                <div className={useSheet ? "flex flex-wrap items-center gap-x-2 gap-y-0.5" : "flex items-center gap-2"}>
                                    <p className={`font-medium text-slate-900 dark:text-white ${useSheet ? "break-words [overflow-wrap:anywhere]" : "truncate"}`}>
                                        {company.name}
                                    </p>
                                    {isActive && (
                                        <span className="px-1.5 py-0.5 text-xs bg-brand-teal/10 text-brand-teal rounded flex-shrink-0">
                                            Активна
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-slate-500 dark:text-slate-400">
                                    {company.edrpou}
                                </p>
                            </div>
                        </button>
                    );
                })}
            </div>

            {/* Footer */}
            <div className="shrink-0 space-y-2 border-t border-slate-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                {filterMode === 'selected' && selectedCompanyIds.length > 0 && (
                    <p>Вибрано {selectedCompanyIds.length} з {companies.length} компаній</p>
                )}
                {filterMode === 'all' && (
                    <p>Показуються дані всіх компаній</p>
                )}
                {filterMode === 'active' && (
                    <p>{independentSelection ? 'Оберіть одну або кілька компаній' : 'Показуються дані тільки активної компанії'}</p>
                )}
                {useSheet && <Button type="button" variant="primary" className="min-h-11 w-full" onClick={() => setIsOpen(false)}>Готово</Button>}
            </div>
        </div>
    );

    return (
        <div className="relative min-w-0" ref={dropdownRef}>
            <Button type="button" variant="outline" size="sm"
                aria-label={`Фільтр компаній: ${getFilterLabel()}`}
                aria-expanded={isOpen} aria-controls={isOpen ? `${id}-panel` : undefined}
                onClick={() => setIsOpen(open => !open)}
                className={`flex max-w-full items-center gap-2 ${useSheet ? 'min-h-11' : ''}`}>
                <Building2 aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span className={useSheet ? 'truncate' : 'hidden truncate sm:inline'}>{useSheet ? 'Компанії' : getFilterLabel()}</span>
                <ChevronDown aria-hidden="true" className={`h-4 w-4 shrink-0 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
            </Button>
            {isOpen && (useSheet ? createPortal(
                <div className="fixed inset-0 z-[70]">
                    <div className="absolute inset-0 bg-black/40" onClick={() => setIsOpen(false)} />
                    {panel}
                </div>, document.body
            ) : panel)}
        </div>
    );
}
