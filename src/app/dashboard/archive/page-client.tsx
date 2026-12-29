'use client';

import Link from "next/link";
import React, { useCallback, useState, useMemo, useRef, useEffect } from "react";
import { archiveCompanySelectionKey, readArchiveReturnCompanies, rememberArchiveReturn, takeArchiveReturn, type ArchiveReturnQuery, type ArchiveReturnState } from './archive-return-state';
import ResponsivePilotView from './components/archive-views/responsive-pilot-view';
import ArchiveActionsSheet from './components/archive-actions-sheet';
import registerStyles from './components/archive-register.module.css';
import ExcelExportPreview from './components/archive-modals/excel-export-preview';
import { Button, Input, cn } from "@/components/ui";
import { Search, FileSpreadsheet, Settings2, Eye, Trash2, Calendar, ChevronLeft, ChevronRight, ArrowUpDown, ArrowUp, ArrowDown, SlidersHorizontal, X, Download, RotateCcw, Table, LayoutGrid, List } from "lucide-react";
// No router needed - all state is client-side
import { getArchiveStatistics } from "@/actions/declarations";
import { getDeclarationsPaginated } from "@/actions/declarations";
import { getArchiveCardPreference, saveArchiveCardPreference } from "@/actions/archive-card-preferences";
import { Declaration, DeclarationWithRawData, SortColumn } from './types';
import { getExcelPreference } from '@/actions/excel-preferences';
import { applyExcelPreset, readBrowserExcelPreset } from '@/lib/excel-preset';
import { DEFAULT_STATS_SETTINGS } from './constants';
import { getRawData, decodeWindows1251 } from './utils';
import ArchiveStatistics from './components/archive-statistics';
import { TabControl } from './components/archive-header';
import { QuickPreviewModal, DeletePeriodModal, StatisticsSettingsModal } from './components/archive-modals';
import { FiltersPanel } from './components/archive-filters';
import InteractiveFilters from './components/archive-filters/mobile-filters';
import { TableView, CardsView, CompactView } from './components/archive-views';
import {
    useArchiveData,
    useArchiveStatistics,
    useArchiveSelection,
    useArchiveDelete
} from './hooks';
import { CompanyBackgroundSync } from '@/components/company-background-sync';
import CompanyFilter from '@/components/company-filter';
import { setArchivePartyQueryParams } from '@/lib/archive-party-filters';
import { BACKGROUND_SYNC_UPDATED_EVENT } from '@/components/background-sync-indicator';

interface ArchiveStatistics {
    total: number;
    totalCustomsValue: number;
    totalInvoiceValue: number;
    totalItems: number;
    topConsignors: Array<{ name: string; count: number; totalValue: number }>;
    topConsignees: Array<{ name: string; count: number; totalValue: number }>;
    topContractHolders: Array<{ name: string; count: number; totalValue: number }>;
    topHSCodes: Array<{ code: string; count: number; totalValue: number }>;
    topDeclarationTypes: Array<{ type: string; count: number; totalValue: number }>;
    topCustomsOffices: Array<{ office: string; count: number; totalValue: number }>;
}

interface ArchivePageClientProps {
    declarations: Declaration[];
    total?: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
    activeTab?: 'list60' | 'list61';
    statistics?: ArchiveStatistics | null;
    activeCompanyId?: string;
    independentCompanyScope?: boolean;
    archiveFormPilot?: boolean;
    archiveFormRollout?: boolean;
    archiveReturnUserId?: string;
    initialCompanyIds?: string[];
}

export default function ArchivePageClient({
    declarations,
    total,
    totalPages: initialTotalPages,
    archiveFormPilot = false,
    archiveFormRollout = false,
    archiveReturnUserId = '',
    initialCompanyIds,
    independentCompanyScope = false,
    activeCompanyId = ''
}: ArchivePageClientProps) {
    // Safety check: ensure declarations is always an array
    const initialDeclarations = Array.isArray(declarations) ? declarations : [];
    const [loadedDeclarations, setLoadedDeclarations] = useState<Declaration[]>(initialDeclarations);
    const [isListLoading, setIsListLoading] = useState(false);
    const [backgroundSyncVersion, setBackgroundSyncVersion] = useState(0);

    useEffect(() => {
        const refresh = () => setBackgroundSyncVersion(version => version + 1);
        window.addEventListener(BACKGROUND_SYNC_UPDATED_EVENT, refresh);
        return () => window.removeEventListener(BACKGROUND_SYNC_UPDATED_EVENT, refresh);
    }, []);
    const [activeTab, setActiveTab] = useState<'list60' | 'list61'>('list61');
    const [searchTerm, setSearchTerm] = useState("");
    const [periodTarget, setPeriodTarget] = useState<{ id: string; name: string } | null>(null);
    const [deleteCompanies, setDeleteCompanies] = useState<{ id: string; name: string; role?: string }[]>([]);
    const [deletePeriodFrom, setDeletePeriodFrom] = useState("");
    const [deletePeriodTo, setDeletePeriodTo] = useState("");
    const selectAllCheckboxRef = useRef<HTMLInputElement>(null);

    const [isExtendedExporting, setIsExtendedExporting] = useState(false);
    const [extendedExportProgress, setExtendedExportProgress] = useState<{
        phase: 'starting' | 'downloading' | 'saving';
        receivedBytes: number;
        totalBytes: number | null;
    } | null>(null);

    const extendedExportAbortRef = useRef<AbortController | null>(null);

    // View mode state (table, cards, compact)
    const [viewMode, setViewMode] = useState<'table' | 'cards' | 'compact'>('table');

    const [isMobile, setIsMobile] = useState(false);

    // Pagination state - client-side pagination
    const [currentPage, setCurrentPage] = useState(1);
    const [itemsPerPage, setItemsPerPage] = useState<number>(20);

    const [serverTotal, setServerTotal] = useState<number>(total ?? initialDeclarations.length);
    const [serverTotalPages, setServerTotalPages] = useState<number>(initialTotalPages ?? 1);

    // Sorting state - read from URL or props
    const [sortColumn, setSortColumn] = useState<SortColumn | null>(null);
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

    // Filters state - will be initialized from URL
    const [filterDateFrom, setFilterDateFrom] = useState<string>('');
    const [filterDateTo, setFilterDateTo] = useState<string>('');
    const [filterCustomsOffice, setFilterCustomsOffice] = useState<string>('');
    const [desktopFilterCurrency, setFilterCurrency] = useState<string>('all');
    const [filterConsignor, setFilterConsignor] = useState<string>('');
    const [filterConsignee, setFilterConsignee] = useState<string>('');
    const [filterRepresentative, setFilterRepresentative] = useState<string>('');
    const [filterCarrier, setFilterCarrier] = useState<string>('');
    const [filterBank, setFilterBank] = useState<string>('');
    const [filterContractHolder, setFilterContractHolder] = useState<string>('');
    const [filterHSCode, setFilterHSCode] = useState<string>('');
    const [filterDeclarationType, setFilterDeclarationType] = useState<string>('');
    const [showFilters, setShowFilters] = useState(false);
    const [showArchiveActions, setShowArchiveActions] = useState(false);
    const [selectedCompanyIds, setSelectedCompanyIds] = useState<string[]>(() => initialCompanyIds ?? []);
    const companySelectionRef = useRef(archiveCompanySelectionKey(activeCompanyId, selectedCompanyIds));
    const [companySelectionReady, setCompanySelectionReady] = useState(false);
    const [returnCompanyIds, setReturnCompanyIds] = useState<string[]>();
    const [returnScopeReconciled, setReturnScopeReconciled] = useState(false);
    const pinnedCompanyIds = returnCompanyIds ?? initialCompanyIds;
    const returnContext = independentCompanyScope ? 'archive' : activeCompanyId;
    const scopeRequired = independentCompanyScope && (!companySelectionReady || selectedCompanyIds.length === 0);

    const archiveRoot = useRef<HTMLDivElement>(null);
    const pendingArchiveScroll = useRef<ArchiveReturnState | null>(null);
    const [isRestoringArchive, setIsRestoringArchive] = useState(false);

    const sanitizedSelectedCompanyIds = useMemo(() => {
        return Array.isArray(selectedCompanyIds)
            ? selectedCompanyIds.map((id) => String(id || '').trim()).filter(Boolean)
            : [];
    }, [selectedCompanyIds]);

    const defaultSelectionKey = archiveCompanySelectionKey(activeCompanyId, []);
    const archiveSelectionKey = archiveCompanySelectionKey(activeCompanyId, sanitizedSelectedCompanyIds);
    const [linkedScopeRevoked, setLinkedScopeRevoked] = useState(false);
    const [invalidPinnedScope, setInvalidPinnedScope] = useState(false);
    const companyLinkUnavailable = linkedScopeRevoked || (independentCompanyScope ? invalidPinnedScope :
        Boolean(pinnedCompanyIds?.length && companySelectionReady && !sanitizedSelectedCompanyIds.length));
    const singleActiveScope = archiveSelectionKey === defaultSelectionKey;
    const modernArchive = archiveFormPilot && activeTab === 'list61';
    // The published archive and preview follow the selection; the original
    // pilot remains active-company-only.
    const pilotLayout = modernArchive && (archiveFormRollout || singleActiveScope);
    useEffect(() => { if (!pilotLayout || !isMobile) setShowArchiveActions(false); }, [pilotLayout,isMobile]);
    const excelPreviewEnabled = modernArchive && (archiveFormRollout || singleActiveScope);
    const mobileFilterPilot = modernArchive && isMobile;
    const archiveReturnEnabled = pilotLayout || mobileFilterPilot;
    const [loadedSelectionKey, setLoadedSelectionKey] = useState<string | null>(() => archiveSelectionKey);
    const selectionPending = archiveFormRollout && loadedSelectionKey !== archiveSelectionKey;
    const periodCompany = companySelectionReady && !selectionPending && sanitizedSelectedCompanyIds.length === 1
        ? deleteCompanies.find(c => c.id === sanitizedSelectedCompanyIds[0] && (c.role === 'OWNER' || c.role === 'MEMBER'))
        : undefined;
    const periodDeleteHint = 'Щоб видалити за період, оберіть одну компанію, у якій маєте право видаляти МД.';
    const closePeriodDelete = () => {
        setPeriodTarget(null);
        setDeletePeriodFrom('');
        setDeletePeriodTo('');
    };
    const openPeriodDelete = () => {
        if (periodCompany) setPeriodTarget({ id: periodCompany.id, name: periodCompany.name });
    };
    const validPeriodTarget = periodTarget && periodCompany?.id === periodTarget.id ? periodTarget : null;
    const filterCurrency = mobileFilterPilot ? 'all' : desktopFilterCurrency;
    const mobileFilterValues = useMemo(() => ({
        dateFrom: filterDateFrom, dateTo: filterDateTo, customsOffice: filterCustomsOffice,
        consignor: filterConsignor, consignee: filterConsignee, representative: filterRepresentative,
        carrier: filterCarrier, bank: filterBank, contractHolder: filterContractHolder,
        hsCode: filterHSCode, declarationType: filterDeclarationType,
    }), [filterDateFrom, filterDateTo, filterCustomsOffice, filterConsignor, filterConsignee,
        filterRepresentative, filterCarrier, filterBank, filterContractHolder, filterHSCode, filterDeclarationType]);
    const mobileFilterSetters = {
        dateFrom: setFilterDateFrom, dateTo: setFilterDateTo, customsOffice: setFilterCustomsOffice,
        consignor: setFilterConsignor, consignee: setFilterConsignee, representative: setFilterRepresentative,
        carrier: setFilterCarrier, bank: setFilterBank, contractHolder: setFilterContractHolder,
        hsCode: setFilterHSCode, declarationType: setFilterDeclarationType,
    };
    const resetArchiveFilters = () => {
        Object.values(mobileFilterSetters).forEach(setter => setter(''));
        setFilterCurrency('all');
        setCurrentPage(1);
    };

    const searchPlaceholder = useMemo(() => {
        if (activeTab === 'list60') {
            return 'Пошук за номером МД, GUID, типом, транспортом...';
        }

        const base = 'Пошук за номером МД, відправником, отримувачем, фактурною вартістю...';
        const active: string[] = [];

        if (filterDateFrom) active.push(`дата від ${filterDateFrom}`);
        if (filterDateTo) active.push(`дата до ${filterDateTo}`);
        if (filterCustomsOffice) active.push('митниця');
        if (filterCurrency !== 'all') active.push('валюта');
        if (filterConsignor) active.push('відправник');
        if (filterConsignee) active.push('отримувач');
        if (filterRepresentative) active.push('декларант/представник');
        if (filterCarrier) active.push('перевізник');
        if (filterBank) active.push('банк');
        if (filterContractHolder) active.push('контрактотримач');
        if (filterHSCode) active.push('УКТЗЕД');
        if (filterDeclarationType) active.push('тип');

        if (active.length === 0) {
            return base;
        }

        return `${base} (активні фільтри: ${active.join(', ')})`;
    }, [
        activeTab,
        filterDateFrom,
        filterDateTo,
        filterCustomsOffice,
        filterCurrency,
        filterConsignor,
        filterConsignee,
        filterRepresentative,
        filterCarrier,
        filterBank,
        filterContractHolder,
        filterHSCode,
        filterDeclarationType,
    ]);

    const [previewDoc, setPreviewDoc] = useState<DeclarationWithRawData | null>(null);
    const openPreview = setPreviewDoc;

    // Grouping state
    const [groupByDate, setGroupByDate] = useState(false);

    // Statistics settings state
    const [showStatsSettings, setShowStatsSettings] = useState(false);
    const [statsSettingsReady, setStatsSettingsReady] = useState(false);
    const [statsSettingsLoading, setStatsSettingsLoading] = useState(Boolean(archiveReturnUserId));
    const [statsSettingsPersistent, setStatsSettingsPersistent] = useState(true);
    // Always initialize with defaults to avoid hydration mismatch
    const [statsSettings, setStatsSettings] = useState<{ [key: string]: boolean }>(DEFAULT_STATS_SETTINGS);

    // Track if component is mounted to avoid hydration issues with formatting
    const [isMounted, setIsMounted] = useState(false);

    useEffect(() => {
        const mq = window.matchMedia('(max-width: 767px)');
        const update = () => setIsMobile(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, []);

    useEffect(() => {
        if (!pilotLayout && isMobile && viewMode !== 'compact') {
            setViewMode('compact');
        }
    }, [isMobile, pilotLayout, viewMode]);

    // Load settings from localStorage after mount to avoid hydration issues
    useEffect(() => {
        setIsMounted(true);
        if (typeof window !== 'undefined') {
            // Tabs & View
            // 61.1-only: ignore persisted tab

            const savedView = localStorage.getItem('archiveViewMode') as 'table' | 'cards' | 'compact';
            if (savedView) setViewMode(savedView);

            const savedItems = localStorage.getItem('archiveItemsPerPage');
            if (savedItems) setItemsPerPage(parseInt(savedItems, 10));
        }
    }, []);

    useEffect(() => {
        if (!archiveReturnUserId) return;
        let cancelled = false;
        void getArchiveCardPreference(archiveReturnUserId).then(result => {
            if (cancelled || !result.ok) return;
            setStatsSettings(result.settings);
            setStatsSettingsPersistent(result.persistent);
            setStatsSettingsReady(true);
        }).catch(() => { /* Keep defaults; opening settings offers a retry. */ })
            .finally(() => { if (!cancelled) setStatsSettingsLoading(false); });
        return () => { cancelled = true; };
    }, [archiveReturnUserId]);

    const loadStatsSettings = useCallback(async () => {
        const result = await getArchiveCardPreference(archiveReturnUserId);
        if (result.ok) {
            setStatsSettings(result.settings);
            setStatsSettingsPersistent(result.persistent);
            setStatsSettingsReady(true);
        }
        return result;
    }, [archiveReturnUserId]);

    const handleStatsSettingsChange = useCallback(async (settings: { [key: string]: boolean }) => {
        const result = await saveArchiveCardPreference(archiveReturnUserId, settings);
        if (result.ok) setStatsSettings(result.settings);
        return result;
    }, [archiveReturnUserId]);
    const loadingExcelPreference = useRef(false);
    const [isLoadingExcelPreference, setIsLoadingExcelPreference] = useState(false);

    // A normal link to Details snapshots the current archive history entry.
    // On Back, requery the saved page before scrolling the dashboard's <main>.
    useEffect(() => {
        const restore = () => {
            const owner = archiveReturnEnabled && archiveReturnUserId && returnContext
                ? { userId: archiveReturnUserId, companyId: returnContext } : null;
            // A link sets the first filter, not the filter we last used on this history entry.
            if (owner && (independentCompanyScope || initialCompanyIds?.length) && !returnCompanyIds) {
                const ids = readArchiveReturnCompanies(window, owner);
                if (ids?.length && archiveCompanySelectionKey(activeCompanyId, ids) !== archiveSelectionKey) {
                    setCompanySelectionReady(false);
                    setReturnCompanyIds(ids);
                    return;
                }
            }
            // Wait until the selector reconciles the saved choices with current memberships.
            if (!companySelectionReady) return;
            // The old linked choice may emit once while the picker validates the return choice.
            // An empty validated choice means access was lost; a nonmatching old choice is not final.
            if (returnCompanyIds && !returnScopeReconciled && sanitizedSelectedCompanyIds.length &&
                archiveCompanySelectionKey(activeCompanyId, returnCompanyIds) !== archiveSelectionKey) return;
            const scope = owner && (!returnCompanyIds || sanitizedSelectedCompanyIds.length)
                ? { ...owner, selectionKey: archiveSelectionKey } : null;
            const saved = takeArchiveReturn(window, scope);
            if (returnCompanyIds && !returnScopeReconciled) setReturnScopeReconciled(true);
            if (!saved) return;
            pendingArchiveScroll.current = saved;
            setIsRestoringArchive(true);
            const { query: q } = saved;
            setSearchTerm(q.search);
            setFilterDateFrom(q.filters.dateFrom);
            setFilterDateTo(q.filters.dateTo);
            setFilterCustomsOffice(q.filters.customsOffice);
            setFilterCurrency(q.filters.currency);
            setFilterConsignor(q.filters.consignor);
            setFilterConsignee(q.filters.consignee);
            setFilterRepresentative(q.filters.representative);
            setFilterCarrier(q.filters.carrier);
            setFilterBank(q.filters.bank);
            setFilterContractHolder(q.filters.contractHolder);
            setFilterHSCode(q.filters.hsCode);
            setFilterDeclarationType(q.filters.declarationType);
            setCurrentPage(q.page);
            setItemsPerPage(q.pageSize);
            setSortColumn(q.sortColumn);
            setSortDirection(q.sortDirection);
            setViewMode(saved.viewMode);
            setGroupByDate(saved.groupByDate);
            setShowFilters(saved.showFilters);
        };
        restore();
        window.addEventListener('popstate', restore);
        return () => window.removeEventListener('popstate', restore);
    }, [activeCompanyId, returnContext, independentCompanyScope, archiveReturnEnabled, archiveReturnUserId, archiveSelectionKey, companySelectionReady, initialCompanyIds, returnCompanyIds, returnScopeReconciled, sanitizedSelectedCompanyIds.length]);

    const readReturnQuery = (): ArchiveReturnQuery => ({
        search: searchTerm,
        filters: {
            dateFrom: filterDateFrom, dateTo: filterDateTo, customsOffice: filterCustomsOffice,
            currency: filterCurrency, consignor: filterConsignor, consignee: filterConsignee,
            representative: filterRepresentative, carrier: filterCarrier, bank: filterBank,
            contractHolder: filterContractHolder, hsCode: filterHSCode, declarationType: filterDeclarationType,
        },
        page: currentPage, pageSize: itemsPerPage, sortColumn, sortDirection,
    });

    const rowSelectionScope = JSON.stringify([archiveSelectionKey, activeTab, readReturnQuery()]);
    const [loadedRowSelectionScope, setLoadedRowSelectionScope] = useState(rowSelectionScope);

    const getArchiveDetailAnchor = (id: string) =>
        Array.from(archiveRoot.current?.querySelectorAll<HTMLElement>('[data-archive-detail]') ?? [])
            .find(button => button.dataset.archiveDetail === id && button.getClientRects().length > 0);

    const onOpenPilotDetails = (id: string) => {
        if (!archiveReturnEnabled || !companySelectionReady || !archiveReturnUserId || !returnContext) return;
        const main = archiveRoot.current?.closest('main');
        const top = main?.scrollTop ?? window.scrollY;
        const button = getArchiveDetailAnchor(id);
        const anchor = button ? { id, offset: button.getBoundingClientRect().top - (main?.getBoundingClientRect().top ?? 0) } : undefined;
        rememberArchiveReturn(window, { userId: archiveReturnUserId, companyId: returnContext, selectionKey: archiveSelectionKey }, id, {
            query: readReturnQuery(), viewMode, groupByDate, showFilters, top, anchor,
        });
    };

    // Loading state for tab switching
    const [isProcessing, setIsProcessing] = useState(false);

    // The pilot receives a true, counted first page from the same action. Avoid
    // repeating that request on hydration, including the active-company selector's
    // initial callback. Once filters change, never reuse the old seeded results.
    const mayReuseSeed = useRef(archiveFormPilot && (!independentCompanyScope || !!initialCompanyIds?.length));
    const [archiveLoadError, setArchiveLoadError] = useState(false);
    useEffect(() => {
        if (scopeRequired || companyLinkUnavailable || (returnCompanyIds && !returnScopeReconciled && (!companySelectionReady ||
            archiveCompanySelectionKey(activeCompanyId, returnCompanyIds) !== archiveSelectionKey))) return;
        const emptyFilters = !searchTerm && !filterDateFrom && !filterDateTo && !filterCustomsOffice &&
            filterCurrency === 'all' && !filterConsignor && !filterConsignee && !filterRepresentative &&
            !filterCarrier && !filterBank && !filterContractHolder && !filterHSCode && !filterDeclarationType;
        const requested = readReturnQuery();
        if (mayReuseSeed.current && !pendingArchiveScroll.current && pilotLayout && (initialCompanyIds ? archiveSelectionKey === archiveCompanySelectionKey(activeCompanyId, initialCompanyIds) : singleActiveScope) && emptyFilters && backgroundSyncVersion === 0 &&
            currentPage === 1 && itemsPerPage === 20 && sortColumn === null && sortDirection === 'desc') {
            setLoadedRowSelectionScope(rowSelectionScope);
            return;
        }
        mayReuseSeed.current = false;
        let cancelled = false;
        let firstFrame = 0;
        let secondFrame = 0;
        const timer = setTimeout(() => {
            setIsListLoading(true);
            setArchiveLoadError(false);

            (async () => {
                try {
                    const result = await getDeclarationsPaginated(
                        currentPage,
                        itemsPerPage,
                        {
                            dateFrom: filterDateFrom,
                            dateTo: filterDateTo,
                            customsOffice: filterCustomsOffice,
                            currency: filterCurrency,
                            consignor: filterConsignor,
                            consignee: filterConsignee,
                            representative: filterRepresentative,
                            carrier: filterCarrier,
                            bank: filterBank,
                            contractHolder: filterContractHolder,
                            hsCode: filterHSCode,
                            declarationType: filterDeclarationType,
                            searchTerm: searchTerm,
                        },
                        sortColumn,
                        sortDirection,
                        activeTab,
                        sanitizedSelectedCompanyIds.length > 0 ? sanitizedSelectedCompanyIds : undefined,
                        ...((independentCompanyScope || pinnedCompanyIds?.length ? [true] : []) as [boolean?])
                    );

                    if (!cancelled) {
                        if (result && 'scopeUnavailable' in result && result.scopeUnavailable) {
                            setLinkedScopeRevoked(true);
                            setLoadedDeclarations([]);
                            return;
                        }
                        const decls = (result as any)?.declarations;
                        const total = Number((result as any)?.total);
                        const totalPages = Number((result as any)?.totalPages);

                        const saved = pendingArchiveScroll.current;
                        if (saved && archiveReturnEnabled && JSON.stringify(saved.query) === JSON.stringify(requested)) {
                            const boundedPage = Number.isFinite(totalPages) && totalPages >= 0
                                ? Math.min(requested.page, Math.max(totalPages, 1)) : requested.page;
                            if (boundedPage !== requested.page) {
                                pendingArchiveScroll.current = { ...saved, query: { ...saved.query, page: boundedPage } };
                                setCurrentPage(boundedPage);
                            } else {
                                pendingArchiveScroll.current = null;
                                setIsRestoringArchive(false);
                                firstFrame = window.requestAnimationFrame(() => {
                                    secondFrame = window.requestAnimationFrame(() => {
                                        const main = archiveRoot.current?.closest('main');
                                        const button = saved.anchor && getArchiveDetailAnchor(saved.anchor.id);
                                        // Smaller/larger headers can shift the same row even when the saved pixel position is valid.
                                        const top = button && saved.anchor
                                            ? (main?.scrollTop ?? window.scrollY) + button.getBoundingClientRect().top
                                                - (main?.getBoundingClientRect().top ?? 0) - saved.anchor.offset
                                            : saved.top;
                                        if (main) main.scrollTo({ top, behavior: 'instant' });
                                        else window.scrollTo({ top, behavior: 'instant' });
                                    });
                                });
                            }
                        } else if (saved) {
                            // A new search/filter made the pending location obsolete.
                            pendingArchiveScroll.current = null;
                            setIsRestoringArchive(false);
                        }

                        if (Array.isArray(decls) || archiveFormRollout) {
                            setLoadedDeclarations(Array.isArray(decls) ? decls : []);
                            setLoadedSelectionKey(archiveSelectionKey);
                            setLoadedRowSelectionScope(rowSelectionScope);
                        }

                        if (Number.isFinite(total)) {
                            setServerTotal(total);
                        } else {
                            setServerTotal(Array.isArray(decls) ? decls.length : 0);
                        }

                        if (Number.isFinite(totalPages) && totalPages >= 0) {
                            setServerTotalPages(totalPages);
                            if (totalPages > 0 && currentPage > totalPages) {
                                setCurrentPage(totalPages);
                            }
                        } else {
                            const fallbackTotalPages = Math.ceil((Number.isFinite(total) ? total : (Array.isArray(decls) ? decls.length : 0)) / itemsPerPage);
                            setServerTotalPages(fallbackTotalPages);
                        }
                    }
                } catch {
                    if (!cancelled) {
                        pendingArchiveScroll.current = null;
                        setIsRestoringArchive(false);
                        setArchiveLoadError(true);
                    }
                } finally {
                    if (!cancelled) {
                        setIsListLoading(false);
                    }
                }
            })();
        }, 400);

        return () => {
            cancelled = true;
            clearTimeout(timer);
            window.cancelAnimationFrame(firstFrame);
            window.cancelAnimationFrame(secondFrame);
        };
    }, [
        pilotLayout,
        scopeRequired,
        independentCompanyScope,
        archiveFormRollout,
        initialCompanyIds,
        pinnedCompanyIds,
        returnCompanyIds,
        returnScopeReconciled,
        companySelectionReady,
        companyLinkUnavailable,
        archiveSelectionKey,
        singleActiveScope,
        activeCompanyId,
        archiveReturnEnabled,
        backgroundSyncVersion,
        activeTab,
        currentPage,
        itemsPerPage,
        filterDateFrom,
        filterDateTo,
        filterCustomsOffice,
        filterCurrency,
        filterConsignor,
        filterConsignee,
        filterRepresentative,
        filterCarrier,
        filterBank,
        filterContractHolder,
        filterHSCode,
        filterDeclarationType,
        searchTerm,
        sortColumn,
        sortDirection,
        sanitizedSelectedCompanyIds,
        rowSelectionScope,
    ]);

    const companyFilteredDeclarations = useMemo(() => {
        return selectionPending || scopeRequired ? [] : loadedDeclarations;
    }, [loadedDeclarations, selectionPending, scopeRequired]);

    // Parse raw data and details using hooks
    const { declarationsWithRawData, declarationsWithDetails } = useArchiveData(companyFilteredDeclarations, activeTab);

    // Hide loading after processing completes
    // This effect runs after tab changes and calculates how long processing should take
    useEffect(() => {
        if (loadedDeclarations.length > 0 && isProcessing) {
            // Calculate processing time based on data size
            // For list61, processing takes longer (needs to parse XML for each declaration)
            const baseTime = activeTab === 'list61' ? 800 : 400;
            const perItemTime = activeTab === 'list61' ? 5 : 2;
            const processingTime = Math.min(3000, baseTime + (loadedDeclarations.length * perItemTime));

            const timer = setTimeout(() => {
                setIsProcessing(false);
            }, processingTime);

            return () => clearTimeout(timer);
        }
    }, [activeTab, loadedDeclarations.length, isProcessing]);

    // Filters used for server-side fetches (list + statistics)
    const filters = {
        dateFrom: filterDateFrom,
        dateTo: filterDateTo,
        customsOffice: filterCustomsOffice,
        currency: filterCurrency,
        consignor: filterConsignor,
        consignee: filterConsignee,
        representative: filterRepresentative,
        carrier: filterCarrier,
        bank: filterBank,
        contractHolder: filterContractHolder,
        hsCode: filterHSCode,
        declarationType: filterDeclarationType,
        searchTerm: searchTerm,
    };

    // When using server-side pagination, the returned page is already filtered by the server.
    // Keep client-side filtering disabled to avoid mismatch with server total/totalPages.
    const filteredDocs = activeTab === 'list61'
        ? (declarationsWithDetails as any)
        : (declarationsWithRawData as any);

    const clientStatistics = useArchiveStatistics({
        filteredDocs: filteredDocs as any,
        activeTab,
    });

    // Sorting is done on the server (via getDeclarationsPaginated).
    const sortedDocs = filteredDocs;

    const [scopeStatistics, setScopeStatistics] = useState<{ key: string; value: any } | null>(null);
    const serverStatistics = scopeStatistics?.key === archiveSelectionKey && !selectionPending ? scopeStatistics.value : null;
    const [isStatsLoading, setIsStatsLoading] = useState(false);
    const [statsExpanded, setStatsExpanded] = useState(false);
    const [statsError, setStatsError] = useState(false);

    // Server-side statistics (for full DB, not just the currently loaded declarations)
    useEffect(() => {
        if (scopeRequired || activeTab !== 'list61' || (pilotLayout && !statsExpanded)) {
            return;
        }

        let cancelled = false;
        const timer = setTimeout(() => {
            setIsStatsLoading(true);
            setStatsError(false);

            (async () => {
                try {
                    const stats = await getArchiveStatistics(
                        {
                            dateFrom: filters.dateFrom,
                            dateTo: filters.dateTo,
                            customsOffice: filters.customsOffice,
                            currency: filters.currency,
                            consignor: filters.consignor,
                            consignee: filters.consignee,
                            representative: filters.representative,
                            carrier: filters.carrier,
                            bank: filters.bank,
                            contractHolder: filters.contractHolder,
                            hsCode: filters.hsCode,
                            declarationType: filters.declarationType,
                            searchTerm: filters.searchTerm,
                        },
                        activeTab,
                        sanitizedSelectedCompanyIds.length > 0 ? sanitizedSelectedCompanyIds : undefined,
                        ...((independentCompanyScope ? [true] : []) as [boolean?])
                    );

                    if (!cancelled) {
                        setScopeStatistics({ key: archiveSelectionKey, value: stats });
                    }
                } catch {
                    if (!cancelled) setStatsError(true);
                } finally {
                    if (!cancelled) {
                        setIsStatsLoading(false);
                    }
                }
            })();
        }, 400);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [
        scopeRequired,
        independentCompanyScope,
        pilotLayout,
        archiveSelectionKey,
        statsExpanded,
        backgroundSyncVersion,
        activeTab,
        filters.dateFrom,
        filters.dateTo,
        filters.customsOffice,
        filters.currency,
        filters.consignor,
        filters.consignee,
        filters.representative,
        filters.carrier,
        filters.bank,
        filters.contractHolder,
        filters.hsCode,
        filters.declarationType,
        filters.searchTerm,
        sanitizedSelectedCompanyIds,
    ]);

    const paginatedDocs: DeclarationWithRawData[] = sortedDocs;
    const totalItems = selectionPending || scopeRequired ? 0 : serverTotal;
    const totalPages = selectionPending || scopeRequired ? 0 : serverTotalPages;
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + sortedDocs.length;

    // No URL syncing - all state is managed client-side

    // A destructive action must refer to records from this loaded page, not a
    // previous query or a company stored in the navigation header.
    const rowsReady = companySelectionReady && !selectionPending && !isRestoringArchive &&
        !archiveLoadError && !isListLoading && loadedRowSelectionScope === rowSelectionScope;
    const { selectedIds, handleSelectAll, handleSelectOne, clearSelection } = useArchiveSelection({
        paginatedDocs: rowsReady ? paginatedDocs : [],
        selectionScope: rowSelectionScope,
    });
    const { isDeleting, handleDeleteOne, handleDeleteSelected, handleDeleteByPeriod } = useArchiveDelete();
    const rowsById = useMemo(() => new Map(paginatedDocs.map(doc => [doc.id, doc])), [paginatedDocs]);
    const writableCompanies = useMemo(() => new Map(deleteCompanies
        .filter(c => c.role === 'OWNER' || c.role === 'MEMBER')
        .map(c => [c.id, c])), [deleteCompanies]);
    const rowCompany = (id: string) => {
        const companyId = rowsById.get(id)?.companyId;
        return rowsReady && companyId ? writableCompanies.get(companyId) : undefined;
    };
    const selectedCompanies = new Set([...selectedIds].map(id => rowsById.get(id)?.companyId));
    const selectedCompany = selectedCompanies.size === 1
        ? rowCompany(selectedIds.values().next().value ?? '') : undefined;
    const selectedDeleteHint = selectedCompanies.size > 1
        ? 'Для видалення виберіть декларації однієї компанії.'
        : 'Вибрані декларації мають бути на цій сторінці й доступні для видалення.';
    const deleteOne = (id: string, mdNumber: string) => {
        const company = rowCompany(id);
        if (company && !isDeleting) void handleDeleteOne(id, mdNumber, company, clearSelection);
    };
    const deleteSelected = () => {
        if (selectedCompany && !isDeleting) void handleDeleteSelected(selectedIds, selectedCompany, clearSelection);
    };
    const selectCurrentPage = (checked: boolean) => {
        if (rowsReady && !isDeleting) handleSelectAll(checked);
    };
    const selectCurrentRow = (id: string, checked: boolean) => {
        if (rowsReady && !isDeleting && rowsById.has(id)) handleSelectOne(id, checked);
    };

    // ============================================
    // OLD CODE - REMOVED (moved to hooks)
    // ============================================
    // Old useMemo definitions for declarationsWithRawData, filteredDocs60, 
    // filteredDocs61, declarationsWithDetails, sortedDocs, statistics, 
    // paginatedDocs have been moved to hooks:
    // - useArchiveData
    // - useArchiveFilters  
    // - useArchiveSorting
    // - useArchiveStatistics
    // - useArchivePagination
    // ============================================

    // OLD CODE REMOVED: declarationsWithRawData useMemo (moved to useArchiveData hook)
    // OLD CODE REMOVED: filteredDocs60 useMemo (moved to useArchiveFilters hook)
    // OLD CODE REMOVED: declarationsWithDetails useMemo (moved to useArchiveData hook)  
    // OLD CODE REMOVED: filteredDocs61 useMemo (moved to useArchiveFilters hook)
    // OLD CODE REMOVED: statistics useMemo (moved to useArchiveStatistics hook)
    // OLD CODE REMOVED: sortedDocs useMemo (moved to useArchiveSorting hook)
    // OLD CODE REMOVED: paginatedDocs calculation (moved to useArchivePagination hook)

    // Virtualization: use for lists > 100 items (for all views without grouping)
    const useVirtualization = sortedDocs.length > 100 && !groupByDate;

    // Group documents by date if grouping is enabled
    const groupedDocs = useMemo(() => {
        if (!groupByDate) {
            return null;
        }

        const groups: { [key: string]: typeof sortedDocs } = {
            'today': [],
            'yesterday': [],
            'thisWeek': [],
            'thisMonth': [],
            'earlier': []
        };

        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const yesterday = new Date(today);
        yesterday.setDate(yesterday.getDate() - 1);
        const weekAgo = new Date(today);
        weekAgo.setDate(weekAgo.getDate() - 7);
        const monthAgo = new Date(today);
        monthAgo.setMonth(monthAgo.getMonth() - 1);

        sortedDocs.forEach((doc: any) => {
            let docDate: Date | null = null;

            if (activeTab === 'list61' && 'extractedData' in doc) {
                const extractedData = (doc as any).extractedData;
                const registeredDate = extractedData?.ccd_registered || getRawData(doc)?.ccd_registered || '';
                if (registeredDate) {
                    try {
                        docDate = new Date(registeredDate.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/, '$1-$2-$3T$4:$5:$6'));
                    } catch {
                        docDate = doc.date;
                    }
                } else {
                    docDate = doc.date;
                }
            } else {
                const registeredDate = getRawData(doc)?.ccd_registered;
                if (registeredDate) {
                    try {
                        docDate = new Date(registeredDate.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/, '$1-$2-$3T$4:$5:$6'));
                    } catch {
                        docDate = doc.date;
                    }
                } else {
                    docDate = doc.date;
                }
            }

            if (!docDate) return;

            const docDateOnly = new Date(docDate.getFullYear(), docDate.getMonth(), docDate.getDate());

            if (docDateOnly.getTime() === today.getTime()) {
                groups.today.push(doc);
            } else if (docDateOnly.getTime() === yesterday.getTime()) {
                groups.yesterday.push(doc);
            } else if (docDate >= weekAgo) {
                groups.thisWeek.push(doc);
            } else if (docDate >= monthAgo) {
                groups.thisMonth.push(doc);
            } else {
                groups.earlier.push(doc);
            }
        });

        return groups;
    }, [sortedDocs, groupByDate, activeTab]);

    // For grouped view, create array of groups with their docs
    const paginatedGroupedDocs = useMemo(() => {
        if (!groupedDocs || !groupByDate) return null;

        const allGrouped: Array<{ group: string; label: string; docs: typeof sortedDocs }> = [];

        if (groupedDocs.today.length > 0) {
            allGrouped.push({ group: 'today', label: 'Сьогодні', docs: groupedDocs.today });
        }
        if (groupedDocs.yesterday.length > 0) {
            allGrouped.push({ group: 'yesterday', label: 'Вчора', docs: groupedDocs.yesterday });
        }
        if (groupedDocs.thisWeek.length > 0) {
            allGrouped.push({ group: 'thisWeek', label: 'Цей тиждень', docs: groupedDocs.thisWeek });
        }
        if (groupedDocs.thisMonth.length > 0) {
            allGrouped.push({ group: 'thisMonth', label: 'Цей місяць', docs: groupedDocs.thisMonth });
        }
        if (groupedDocs.earlier.length > 0) {
            allGrouped.push({ group: 'earlier', label: 'Раніше', docs: groupedDocs.earlier });
        }

        return allGrouped;
    }, [groupedDocs, groupByDate]);

    // Handle sort column click
    const handleSort = (column: SortColumn) => {
        const newDirection = sortColumn === column && sortDirection === 'asc' ? 'desc' : 'asc';
        setSortColumn(column);
        setSortDirection(newDirection);
        setCurrentPage(1);
    };

    const [excelPreviewQuery, setExcelPreviewQuery] = useState<string | null>(null);
    useEffect(() => {
        setExcelPreviewQuery(null);
    }, [activeCompanyId, archiveSelectionKey, excelPreviewEnabled]);

    const buildExtendedExportQuery = (debug: boolean) => {
        const params = new URLSearchParams();

        if (filterDateFrom) params.set('dateFrom', filterDateFrom);
        if (filterDateTo) params.set('dateTo', filterDateTo);
        if (filterCustomsOffice) params.set('customsOffice', filterCustomsOffice);
        if (filterCurrency && filterCurrency !== 'all') params.set('currency', filterCurrency);
        if (filterConsignor) params.set('consignor', filterConsignor);
        if (filterConsignee) params.set('consignee', filterConsignee);
        setArchivePartyQueryParams(params, filters);
        if (filterContractHolder) params.set('contractHolder', filterContractHolder);
        if (filterHSCode) params.set('hsCode', filterHSCode);
        if (filterDeclarationType) params.set('declarationType', filterDeclarationType);
        if (searchTerm) params.set('searchTerm', searchTerm);

        if (sanitizedSelectedCompanyIds.length > 0) {
            params.set('companyIds', sanitizedSelectedCompanyIds.join(','));
        } else if (pilotLayout && activeCompanyId) {
            // Freeze the company along with the filters even if the active company changes.
            params.set('companyIds', activeCompanyId);
        }

        if (independentCompanyScope) params.set('scope', 'selected');
        if (debug) params.set('debug', '1');
        return params;
    };

    const exportWaitingForCompany = scopeRequired || (archiveFormRollout && !companySelectionReady);

    const handleExtendedExport = async (e?: React.MouseEvent) => {
        if (activeTab !== 'list61') {
            alert('Розширений експорт доступний лише на вкладці "Деталі декларацій"');
            return;
        }
        if (loadingExcelPreference.current || extendedExportAbortRef.current || exportWaitingForCompany) return;
        const scopeAtStart = archiveSelectionKey;
        const params = buildExtendedExportQuery(e?.shiftKey === true);
        loadingExcelPreference.current = true;
        setIsLoadingExcelPreference(true);
        try {
            // Fetch on every new export so a save from another device is picked up.
            // The subsequent preview and download use the same captured query.
            const result = await getExcelPreference();
            if (archiveFormRollout && scopeAtStart !== companySelectionRef.current) return;
            if (!result.ok) {
                alert(result.error);
                return;
            }
            applyExcelPreset(params, result.preset ?? readBrowserExcelPreset());
            const query = params.toString();
            if (excelPreviewEnabled) {
                setExcelPreviewQuery(query);
            } else if (confirm('Експорт може тривати довго, якщо декларацій багато. Продовжити?')) {
                void downloadExtendedExport(query);
            }
        } catch {
            alert('Не вдалося завантажити шаблон Excel. Спробуйте ще раз.');
        } finally {
            loadingExcelPreference.current = false;
            setIsLoadingExcelPreference(false);
        }
    };

    // The confirmed download uses exactly the same filters as the preview.
    const downloadExtendedExport = async (query: string) => {
        if (extendedExportAbortRef.current) return;
        extendedExportAbortRef.current = new AbortController();

        setIsExtendedExporting(true);
        setExtendedExportProgress({ phase: 'starting', receivedBytes: 0, totalBytes: null });

        try {
            const url = `/api/archive/export-extended?${query}`;
            const res = await fetch(url, { signal: extendedExportAbortRef.current.signal });
            if (!res.ok) {
                const text = await res.text().catch(() => '');
                throw new Error(text || `Export failed (${res.status})`);
            }

            const contentLengthHeader = res.headers.get('content-length');
            const totalBytes = contentLengthHeader ? Number(contentLengthHeader) : null;
            const filename =
                parseFilenameFromContentDisposition(res.headers.get('content-disposition')) ||
                `Розширений_експорт_${new Date().toISOString().split('T')[0]}.xlsx`;

            if (!res.body) {
                const blob = await res.blob();
                setExtendedExportProgress({ phase: 'saving', receivedBytes: blob.size, totalBytes: blob.size });
                const objectUrl = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = objectUrl;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                a.remove();
                URL.revokeObjectURL(objectUrl);
                return;
            }

            setExtendedExportProgress({ phase: 'downloading', receivedBytes: 0, totalBytes: Number.isFinite(totalBytes as any) ? (totalBytes as number) : null });

            const reader = res.body.getReader();
            const chunks: BlobPart[] = [];
            let received = 0;

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    chunks.push(value);
                    received += value.byteLength;
                    setExtendedExportProgress((prev) => {
                        if (!prev) return prev;
                        return { ...prev, phase: 'downloading', receivedBytes: received, totalBytes: prev.totalBytes };
                    });
                }
            }

            setExtendedExportProgress((prev) => ({
                phase: 'saving',
                receivedBytes: received,
                totalBytes: prev?.totalBytes ?? totalBytes,
            }));

            const blob = new Blob(chunks, {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            });

            const objectUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = objectUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(objectUrl);
        } catch (e: any) {
            if (e?.name === 'AbortError') {
                return;
            }
            const message = e instanceof Error ? e.message : String(e);
            alert(`Помилка експорту.\n${message}`);
        } finally {
            setIsExtendedExporting(false);
            setExtendedExportProgress(null);
            extendedExportAbortRef.current = null;
        }
    };

    const handleCancelExtendedExport = useCallback(() => {
        try {
            extendedExportAbortRef.current?.abort();
        } catch {
            // ignore
        }
    }, []);

    const extendedExportPhaseLabel = (phase: string) => {
        switch (phase) {
            case 'starting':
                return 'Підготовка експорту';
            case 'downloading':
                return 'Завантаження файлу';
            case 'saving':
                return 'Збереження файлу';
            default:
                return 'Експорт...';
        }
    };

    const parseFilenameFromContentDisposition = (contentDisposition: string | null): string | null => {
        if (!contentDisposition) return null;
        const matchUtf8 = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
        if (matchUtf8?.[1]) {
            try {
                return decodeURIComponent(matchUtf8[1]);
            } catch {
                return matchUtf8[1];
            }
        }

        const matchPlain = contentDisposition.match(/filename="?([^";]+)"?/i);
        return matchPlain?.[1] || null;
    };

    const formatBytes = (bytes: number) => {
        if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB'];
        let v = bytes;
        let idx = 0;
        while (v >= 1024 && idx < units.length - 1) {
            v /= 1024;
            idx += 1;
        }
        return `${v.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
    };

    // Save view mode to localStorage
    useEffect(() => {
        if (typeof window !== 'undefined') {
            localStorage.setItem('archiveViewMode', viewMode);
        }
    }, [viewMode]);

    // A history restore applies search, pagination and filters together. The
    // usual input and tab resets must not overwrite that restored query.
    useEffect(() => {
        if (pendingArchiveScroll.current) return;
        setCurrentPage(1);
    }, [searchTerm]);

    // Reset sorting when tab changes
    useEffect(() => {
        if (pendingArchiveScroll.current) return;
        setSortColumn(null);
        setSortDirection('desc');
    }, [activeTab]);

    // Reset filters when tab changes
    useEffect(() => {
        if (pendingArchiveScroll.current) return;
        setFilterStatus('all');
        setFilterDateFrom('');
        setFilterDateTo('');
        setFilterCustomsOffice('');
        setFilterCurrency('all');
        setFilterInvoiceValueFrom('');
        setFilterInvoiceValueTo('');
    }, [activeTab]);

    // Reset removed filters (kept no-op for compatibility)
    const setFilterStatus = (_value: string) => { };
    const setFilterInvoiceValueFrom = (_value: string) => { };
    const setFilterInvoiceValueTo = (_value: string) => { };

    // OLD CODE REMOVED: Selection and delete handlers moved to hooks:
    // - useArchiveSelection (handleSelectAll, handleSelectOne)
    // - useArchiveDelete (handleDeleteOne, handleDeleteSelected, handleDeleteByPeriod)

    // For virtualization, check all sortedDocs, otherwise check paginatedDocs
    const docsToCheck = useVirtualization ? sortedDocs : paginatedDocs;
    const allSelected = docsToCheck.length > 0 && docsToCheck.every((doc: any) => selectedIds.has(doc.id));
    const someSelected = docsToCheck.some((doc: any) => selectedIds.has(doc.id)) && !allSelected;

    useEffect(() => {
        if (selectAllCheckboxRef.current) {
            selectAllCheckboxRef.current.indeterminate = someSelected;
        }

    }, [someSelected]);

    const statsContent = (
        <ArchiveStatistics
                    statistics={serverStatistics || clientStatistics || { total: 0, totalCustomsValue: 0, totalInvoiceValue: 0, totalItems: 0, topConsignors: [], topConsignees: [], topRepresentatives: [], topCarriers: [], topBanks: [], topContractHolders: [], topHSCodes: [], topDeclarationTypes: [], topCustomsOffices: [] }}
                    statsSettings={statsSettings}
                    isMounted={isMounted}
                    onSettingsClick={() => setShowStatsSettings(true)}
                    onFilterByType={(type) => {
                        setFilterDeclarationType(type);
                        setCurrentPage(1);
                    }}
                    onFilterByOffice={(office) => {
                        setFilterCustomsOffice(office);
                        setCurrentPage(1);
                    }}
                    onFilterByConsignor={(name) => {
                        setFilterConsignor(name);
                        setCurrentPage(1);
                    }}
                    onFilterByConsignee={(name) => {
                        setFilterConsignee(name);
                        setCurrentPage(1);
                    }}
                    onFilterByRepresentative={(name) => {
                        setFilterRepresentative(name);
                        setCurrentPage(1);
                    }}
                    onFilterByCarrier={(name) => {
                        setFilterCarrier(name);
                        setCurrentPage(1);
                    }}
                    onFilterByBank={(name) => {
                        setFilterBank(name);
                        setCurrentPage(1);
                    }}
                    onFilterByContractHolder={(name) => {
                        setFilterContractHolder(name);
                        setCurrentPage(1);
                    }}
                    onFilterByHSCode={(code) => {
                        setFilterHSCode(code);
                        setCurrentPage(1);
                    }}
                />
    );

    const excelExportPercent = extendedExportProgress?.totalBytes
        ? Math.min(100, Math.round((Math.max(0, extendedExportProgress.receivedBytes) / extendedExportProgress.totalBytes) * 100))
        : undefined;

    if (companyLinkUnavailable) return (
        <div className="space-y-3">
            <h1 className="text-2xl font-bold">Архів декларацій</h1>
            <p role="alert">Компанії з посилання більше не доступні. Оберіть компанії в архіві.</p>
            <Link className="underline" href="/dashboard/archive">Відкрити архів і вибрати компанії</Link>
        </div>
    );

    return (
        <div className={pilotLayout ? registerStyles.root : "space-y-6 max-w-7xl mx-auto"} ref={archiveRoot}>
            {!pilotLayout && companySelectionReady && !selectionPending && sanitizedSelectedCompanyIds.length > 0 &&
                <CompanyBackgroundSync companyIds={sanitizedSelectedCompanyIds}
                    companyName={deleteCompanies.find(company => company.id === sanitizedSelectedCompanyIds[0])?.name} />}
            {excelPreviewQuery !== null && excelPreviewEnabled && (
                <ExcelExportPreview
                    key={excelPreviewQuery}
                    query={excelPreviewQuery}
                    onClose={() => setExcelPreviewQuery(null)}
                    onDownload={({ found, ready, selection }) => {
                        const params = new URLSearchParams(excelPreviewQuery);
                        params.set('expectedCounts', `${found},${ready}`);
                        if (selection) params.set('expectedSelection', selection);
                        setExcelPreviewQuery(null);
                        void downloadExtendedExport(params.toString());
                    }}
                />
            )}
            {isExtendedExporting && extendedExportProgress && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 sm:p-6 md:p-10">
                    <div className="absolute inset-0 bg-slate-950/40 backdrop-blur-sm" />
                    <div className="relative bg-white dark:bg-slate-900 rounded-lg shadow-xl max-w-lg w-full p-6 border border-slate-200 dark:border-slate-800">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            Розширений експорт
                        </div>
                        <div className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                            {extendedExportPhaseLabel(extendedExportProgress.phase)}
                        </div>

                        <div className="mt-4">
                            <div role="progressbar" aria-label="Підготовка файлу Excel" aria-valuenow={excelExportPercent} className="w-full h-2 overflow-hidden bg-slate-200 dark:bg-slate-800 rounded">
                                <div
                                    className={`h-2 bg-brand-blue rounded ${excelExportPercent === undefined ? 'animate-shimmer' : ''}`}
                                    style={{ width: excelExportPercent === undefined ? '35%' : `${excelExportPercent}%` }}
                                />
                            </div>
                            <div className="mt-2 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                                <span>
                                    {formatBytes(extendedExportProgress.receivedBytes)}
                                    {extendedExportProgress.totalBytes ? ` / ${formatBytes(extendedExportProgress.totalBytes)}` : ''}
                                </span>
                                <span>{excelExportPercent === undefined ? '...' : `${excelExportPercent}%`}</span>
                            </div>
                        </div>

                        <div className="mt-6 flex justify-end">
                            <Button
                                variant="outline"
                                className="gap-2"
                                onClick={handleCancelExtendedExport}
                            >
                                Скасувати експорт
                            </Button>
                        </div>
                    </div>
                </div>
            )}

            {/* Loading Progress Bar - Show immediately when processing */}
            {isProcessing && (
                <div className="bg-white rounded-lg border border-slate-200 p-4 shadow-sm animate-in fade-in duration-200">
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-sm">
                            <span className="text-slate-600 font-medium">
                                {activeTab === 'list60'
                                    ? 'Обробка списку декларацій...'
                                    : 'Обробка деталей декларацій...'}
                            </span>
                            <span className="text-slate-500">
                                {loadedDeclarations.length} декларацій
                            </span>
                        </div>
                        <div className="w-full bg-slate-200 rounded-full h-2 overflow-hidden relative">
                            <div
                                className="h-full bg-brand-blue rounded-full absolute animate-shimmer"
                                style={{
                                    width: '45%'
                                }}
                            ></div>
                        </div>
                        <p className="text-xs text-slate-400 mt-1">
                            {activeTab === 'list61'
                                ? 'Парсинг XML та обробка деталей...'
                                : 'Обробка даних...'}
                        </p>
                    </div>
                </div>
            )}

            {/* Page Header */}
            <div className={cn("flex flex-col sm:flex-row sm:items-center justify-between gap-4",pilotLayout && registerStyles.header)}>
                <div>
                    {pilotLayout && <p className={registerStyles.kicker}>Робочий реєстр</p>}
                    <h1 className={pilotLayout ? registerStyles.title : "text-2xl font-bold text-slate-900"}>Архів декларацій</h1>
                    <p className={pilotLayout ? registerStyles.muted : "text-slate-500"}>Перегляд та експорт митних декларацій</p>
                </div>
                <div className={cn("flex items-center gap-2",pilotLayout && registerStyles.headActions)}>
                    <div className={pilotLayout ? registerStyles.companyArea : undefined}>
                    {pilotLayout && deleteCompanies.length>1 && <p className={registerStyles.scopeLabel}>Компанії в архіві</p>}
                    <CompanyFilter
                        initialCompanyIds={pinnedCompanyIds}
                        enableMobileSheet={archiveFormPilot}
                        waitForCompanyList={archiveFormPilot}
                        onCompaniesLoaded={setDeleteCompanies}
                        onFilterChange={(companyIds, unavailable) => {
                            if (independentCompanyScope) setInvalidPinnedScope(unavailable === true);
                            const nextScope = archiveCompanySelectionKey(activeCompanyId, companyIds);
                            if (companySelectionRef.current !== nextScope) {
                                companySelectionRef.current = nextScope;
                                closePeriodDelete();
                                pendingArchiveScroll.current = null;
                                setIsRestoringArchive(false);
                                if (archiveFormRollout) {
                                    setLoadedSelectionKey(null);
                                    setExcelPreviewQuery(null);
                                    setScopeStatistics(null);
                                    clearSelection();
                                    setPreviewDoc(null);
                                }
                                setCurrentPage(1);
                            }
                            setSelectedCompanyIds(previous =>
                                previous.length === companyIds.length && previous.every((id, index) => id === companyIds[index])
                                    ? previous : companyIds);
                            setCompanySelectionReady(true);
                        }}
                        activeCompanyId={activeCompanyId}
                        independentSelection={independentCompanyScope}
                        storageKey={independentCompanyScope ? `archiveCompanyFilter:${archiveReturnUserId}` : undefined}
                    />
                    </div>
                    <div className={cn("hidden sm:flex items-center gap-2",pilotLayout && registerStyles.desktopControls)}>
                        <Button
                            variant="outline"
                            className="gap-2"
                            onClick={(e) => handleExtendedExport(e)}
                            disabled={isExtendedExporting || isLoadingExcelPreference || exportWaitingForCompany}
                            title={exportWaitingForCompany ? (companySelectionReady ? 'Оберіть компанії для експорту' : 'Експорт доступний після завантаження списку компаній') : undefined}
                        >
                            <FileSpreadsheet className="w-4 h-4" />
                            Експорт в Excel
                        </Button>
                        <Link href="/dashboard/settings?section=appearance&panel=export#export-settings" target="_blank" rel="noopener noreferrer"
                            aria-label="Колонки Excel (нова вкладка)" title="Колонки Excel (нова вкладка)"
                            className="grid min-h-11 min-w-11 place-items-center rounded-md border border-slate-200 text-brand-blue focus-visible:outline-2 focus-visible:outline-brand-teal dark:border-slate-700 dark:text-brand-teal">
                            <Settings2 className="size-4" aria-hidden="true" />
                        </Link>
                        <Button
                            variant="outline"
                            className="gap-2 text-red-600 hover:text-red-700 hover:bg-red-50"
                            onClick={openPeriodDelete} disabled={!periodCompany || isDeleting} title={!periodCompany ? periodDeleteHint : undefined}
                        >
                            <Calendar className="w-4 h-4" />
                            Видалити за період
                        </Button>
                    </div>
                </div>
            </div>

            {pilotLayout && companySelectionReady && !selectionPending && sanitizedSelectedCompanyIds.length > 0 &&
                <CompanyBackgroundSync companyIds={sanitizedSelectedCompanyIds}
                    companyName={deleteCompanies.find(company => company.id === sanitizedSelectedCompanyIds[0])?.name} />}

            {archiveFormPilot && !pilotLayout && (
                <details className="rounded-lg border border-slate-200 bg-white sm:hidden">
                    <summary className="cursor-pointer px-3 py-3 text-sm font-medium">Дії архіву</summary>
                    <div className="grid gap-2 px-3 pb-3">
                        <Button type="button" variant="outline" className="min-h-11 justify-start gap-2 whitespace-normal"
                            onClick={handleExtendedExport} disabled={isExtendedExporting || isLoadingExcelPreference || exportWaitingForCompany}
                            title={exportWaitingForCompany ? (companySelectionReady ? 'Оберіть компанії для експорту' : 'Експорт доступний після завантаження списку компаній') : undefined}>
                            <FileSpreadsheet className="size-4 shrink-0" /> Експорт в Excel
                        </Button>
                        <Button type="button" variant="outline" className="min-h-11 justify-start gap-2 whitespace-normal"
                            onClick={() => setGroupByDate(previous => !previous)} aria-pressed={groupByDate}>
                            <Calendar className="size-4 shrink-0" /> Групувати по датах
                        </Button>
                        <Button type="button" variant="outline" className="min-h-11 justify-start gap-2 whitespace-normal text-red-700"
                            onClick={openPeriodDelete} disabled={!periodCompany || isDeleting} title={!periodCompany ? periodDeleteHint : undefined}>
                            <Trash2 className="size-4 shrink-0" /> Видалити за період
                        </Button>
                    </div>
                </details>
            )}
            {archiveFormPilot && !pilotLayout && selectedIds.size > 0 && (
                <div className="sm:hidden">
                    <Button type="button" variant="outline" className="min-h-11 gap-2 text-red-700"
                        onClick={deleteSelected} disabled={!selectedCompany || isDeleting}>
                        <Trash2 className="size-4" /> Видалити вибрані ({selectedIds.size})
                    </Button>
                </div>
            )}

            {!pilotLayout && activeTab === 'list61' && statsContent}

            {/* Tabs and View Mode */}
            <div className={cn("flex items-center justify-between gap-4",pilotLayout && registerStyles.viewRow)}>
                {!pilotLayout && <div className="bg-slate-100 dark:bg-slate-800 p-1 rounded-lg inline-flex gap-1">
                    <TabControl
                        active={activeTab === 'list61'}
                        onClick={() => {
                            if (activeTab !== 'list61') {
                                // Set processing state immediately before tab change
                                setIsProcessing(true);
                                // Change tab on next tick to allow UI to update first
                                setTimeout(() => {
                                    setActiveTab('list61');
                                    setCurrentPage(1);
                                }, 10);
                            }
                        }}
                        label="Деталі декларацій"
                    />
                </div>}

                {/* View Mode Switcher */}
                <div className={cn("hidden sm:flex items-center gap-2",pilotLayout && registerStyles.desktopControls)}>
                    <span className="text-sm text-slate-600">Відображення:</span>
                    <div className="bg-slate-100 p-1 rounded-lg inline-flex gap-1">
                        <button
                            onClick={() => setViewMode('table')} aria-pressed={viewMode === 'table'}
                            className={cn(
                                "px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5",
                                viewMode === 'table'
                                    ? "bg-white text-slate-900 shadow-sm"
                                    : "text-slate-600 hover:text-slate-900"
                            )}
                            title="Таблиця"
                        >
                            <Table className="w-4 h-4" />
                            <span className="hidden sm:inline">Таблиця</span>
                        </button>
                        <button
                            onClick={() => setViewMode('cards')} aria-pressed={viewMode === 'cards'}
                            className={cn(
                                "px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5",
                                viewMode === 'cards'
                                    ? "bg-white text-slate-900 shadow-sm"
                                    : "text-slate-600 hover:text-slate-900"
                            )}
                            title="Картки"
                        >
                            <LayoutGrid className="w-4 h-4" />
                            <span className="hidden sm:inline">Картки</span>
                        </button>
                        <button
                            onClick={() => setViewMode('compact')} aria-pressed={viewMode === 'compact'}
                            className={cn(
                                "px-3 py-1.5 rounded-md text-sm font-medium transition-colors flex items-center gap-1.5",
                                viewMode === 'compact'
                                    ? "bg-white text-slate-900 shadow-sm"
                                    : "text-slate-600 hover:text-slate-900"
                            )}
                            title="Компактний"
                        >
                            <List className="w-4 h-4" />
                            <span className="hidden sm:inline">Компактний</span>
                        </button>
                    </div>
                </div>
            </div>

            {/* Search and Filters - Only show filters for list61 */}
            <div className="space-y-4">
                <div className={cn("flex flex-col sm:flex-row gap-4",pilotLayout && registerStyles.searchRow)}>
                    <div className={cn("flex-1 relative",pilotLayout && registerStyles.searchField)}>
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                        <Input
                            aria-label="Пошук декларацій"
                            placeholder={pilotLayout ? 'Номер МД або назва компанії' : searchPlaceholder}
                            value={searchTerm}
                            onChange={(e) => {
                                setSearchTerm(e.target.value);
                                if (pilotLayout) setCurrentPage(1);
                                // URL will be updated by useEffect with debounce
                            }}
                            className={cn("pl-10",pilotLayout && registerStyles.searchInput)}
                        />
                    </div>
                    {activeTab === 'list61' && (
                        <Button
                            variant="outline"
                            className={cn("gap-2",pilotLayout && registerStyles.filterAction)}
                            aria-expanded={showFilters}
                            onClick={() => {setShowArchiveActions(false);setShowFilters(!showFilters);}}
                        >
                            <SlidersHorizontal className="w-4 h-4" />
                            Фільтри
                            {(filterDateFrom || filterDateTo || filterCustomsOffice || filterCurrency !== 'all' || filterConsignor || filterConsignee || filterRepresentative || filterCarrier || filterBank || filterContractHolder || filterHSCode || filterDeclarationType) && (
                                <span className="bg-brand-blue text-white text-xs rounded-full px-2 py-0.5">
                                    {(filterDateFrom ? 1 : 0) +
                                        (filterDateTo ? 1 : 0) +
                                        (filterCustomsOffice ? 1 : 0) +
                                        (filterCurrency !== 'all' ? 1 : 0) +
                                        (filterConsignor ? 1 : 0) +
                                        (filterConsignee ? 1 : 0) +
                                        (filterRepresentative ? 1 : 0) +
                                        (filterCarrier ? 1 : 0) +
                                        (filterBank ? 1 : 0) +
                                        (filterContractHolder ? 1 : 0) +
                                        (filterHSCode ? 1 : 0) +
                                        (filterDeclarationType ? 1 : 0)}
                                </span>
                            )}
                        </Button>
                    )}
                    {pilotLayout && isMobile && <Button type="button" variant="outline" className={registerStyles.mobileAction}
                        aria-expanded={showArchiveActions} aria-haspopup="dialog"
                        onClick={()=>{setShowFilters(false);setShowArchiveActions(true);}}>
                        <List className="size-4" aria-hidden="true"/> Дії{selectedIds.size>0 ? ` (${selectedIds.size})` : ''}
                    </Button>}
                    {(filterDateFrom || filterDateTo || filterCustomsOffice || filterCurrency !== 'all' || filterConsignor || filterConsignee || filterRepresentative || filterCarrier || filterBank || filterContractHolder || filterHSCode || filterDeclarationType) && (
                        <Button
                            variant="outline"
                            className={cn("gap-2 text-slate-600 hover:text-slate-900",pilotLayout && registerStyles.resetAction)}
                            onClick={() => {
                                resetArchiveFilters();
                            }}
                        >
                            <RotateCcw className="w-4 h-4" />
                            Скинути
                        </Button>
                    )}
                    <div className={cn("hidden sm:flex items-center gap-4",pilotLayout && registerStyles.desktopControls)}>
                        <Button
                            variant={groupByDate ? "primary" : "outline"}
                            className="gap-2"
                            onClick={() => setGroupByDate(!groupByDate)}
                        >
                            <Calendar className="w-4 h-4" />
                            Групувати по датах
                        </Button>
                        {selectedIds.size > 0 && (
                            <Button
                                variant="outline"
                                className="gap-2 text-red-600 hover:text-red-700 hover:bg-red-50"
                                onClick={deleteSelected}
                                disabled={!selectedCompany || isDeleting}
                            >
                                <Trash2 className="w-4 h-4" />
                                Видалити вибрані ({selectedIds.size})
                            </Button>
                        )}
                    </div>
                </div>

                {pilotLayout && isMobile && <ArchiveActionsSheet
                    open={showArchiveActions} onClose={()=>setShowArchiveActions(false)}
                    viewMode={viewMode} onViewMode={setViewMode}
                    sortColumn={sortColumn} sortDirection={sortDirection} onSort={handleSort}
                    groupByDate={groupByDate} onGroup={()=>setGroupByDate(previous=>!previous)}
                    exportDisabled={isExtendedExporting || isLoadingExcelPreference || exportWaitingForCompany}
                    exportHint={exportWaitingForCompany ? (companySelectionReady ? 'Оберіть компанії для експорту' : 'Експорт доступний після завантаження списку компаній') : undefined}
                    onExport={handleExtendedExport}
                    periodDisabled={!periodCompany || isDeleting} periodHint={!periodCompany ? periodDeleteHint : undefined}
                    onPeriodDelete={openPeriodDelete}
                    selectedCount={selectedIds.size} selectedDeleteDisabled={!selectedCompany || isDeleting}
                    onSelectedDelete={deleteSelected}/>}
                {!scopeRequired && showFilters && mobileFilterPilot && (
                    <InteractiveFilters
                        requireExactCompanies={independentCompanyScope}
                        values={mobileFilterValues}
                        companyIds={sanitizedSelectedCompanyIds.length > 0 ? sanitizedSelectedCompanyIds : undefined}
                        onChange={(field, value) => {
                            mobileFilterSetters[field](value);
                            setCurrentPage(1);
                        }}
                        onClear={resetArchiveFilters}
                        onClose={() => setShowFilters(false)}
                    />
                )}
                {/* Legacy mobile layout outside the pilot. */}
                {activeTab === 'list61' && showFilters && isMobile && !mobileFilterPilot && (
                    <div className="fixed inset-0 z-[60]">
                        <div
                            className="absolute inset-0 bg-black/40"
                            onClick={() => setShowFilters(false)}
                        />
                        <div className="absolute inset-x-0 bottom-0 bg-white rounded-t-2xl border-t border-slate-200 p-4 max-h-[85vh] overflow-auto">
                            <div className="flex items-center justify-between mb-3">
                                <div className="text-sm font-semibold text-slate-900">Фільтри</div>
                                <button
                                    className="p-2 text-slate-500 hover:text-slate-900"
                                    onClick={() => setShowFilters(false)}
                                    aria-label="Закрити"
                                >
                                    <X className="w-5 h-5" />
                                </button>
                            </div>

                            <div className="space-y-4">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                    <div>
                                        <label className="block text-sm font-medium text-slate-700 mb-1.5">Дата від</label>
                                        <Input
                                            type="date"
                                            value={filterDateFrom}
                                            onChange={(e) => {
                                                setFilterDateFrom(e.target.value);
                                                setCurrentPage(1);
                                            }}
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-slate-700 mb-1.5">Дата до</label>
                                        <Input
                                            type="date"
                                            value={filterDateTo}
                                            onChange={(e) => {
                                                setFilterDateTo(e.target.value);
                                                setCurrentPage(1);
                                            }}
                                        />
                                    </div>
                                </div>

                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Митниця</label>
                                    <Input
                                        placeholder="Введіть код митниці..."
                                        value={filterCustomsOffice}
                                        onChange={(e) => {
                                            setFilterCustomsOffice(e.target.value);
                                            setCurrentPage(1);
                                        }}
                                        list="archive-customs-office-suggestions"
                                    />
                                </div>

                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Тип декларації</label>
                                    <Input
                                        placeholder="Напр. 01 / 02 / 03"
                                        value={filterDeclarationType}
                                        onChange={(e) => {
                                            setFilterDeclarationType(e.target.value);
                                            setCurrentPage(1);
                                        }}
                                        list="archive-declaration-type-suggestions"
                                    />
                                </div>

                                <div>
                                    <label className="block text-sm font-medium text-slate-700 mb-1.5">Валюта</label>
                                    <select
                                        value={filterCurrency}
                                        onChange={(e) => {
                                            setFilterCurrency(e.target.value);
                                            setCurrentPage(1);
                                        }}
                                        className="w-full px-3 py-2 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-brand-blue focus:border-transparent"
                                    >
                                        <option value="all">Всі</option>
                                        <option value="USD">USD</option>
                                        <option value="EUR">EUR</option>
                                        <option value="UAH">UAH</option>
                                        <option value="GBP">GBP</option>
                                        <option value="PLN">PLN</option>
                                    </select>
                                </div>
                            </div>

                            <div className="pt-4 mt-4 border-t border-slate-200 flex items-center justify-between gap-3">
                                <Button
                                    variant="outline"
                                    className="gap-2 flex-1 text-slate-600 hover:text-slate-900"
                                    onClick={() => {
                                        setFilterDateFrom('');
                                        setFilterDateTo('');
                                        setFilterCustomsOffice('');
                                        setFilterCurrency('all');
                                        setFilterRepresentative('');
                                        setFilterCarrier('');
                                        setFilterBank('');
                                        setFilterDeclarationType('');
                                        setCurrentPage(1);
                                    }}
                                >
                                    <RotateCcw className="w-4 h-4" />
                                    Скинути
                                </Button>
                                <Button
                                    variant="primary"
                                    className="flex-1"
                                    onClick={() => setShowFilters(false)}
                                >
                                    Готово
                                </Button>
                            </div>
                        </div>
                    </div>
                )}

                {!scopeRequired && showFilters && !isMobile && pilotLayout && (
                    <InteractiveFilters
                        requireExactCompanies={independentCompanyScope}
                        values={mobileFilterValues}
                        companyIds={sanitizedSelectedCompanyIds.length > 0 ? sanitizedSelectedCompanyIds : undefined}
                        desktopCurrency={{
                            value: filterCurrency,
                            onChange: value => { setFilterCurrency(value); setCurrentPage(1); },
                        }}
                        onChange={(field, value) => {
                            mobileFilterSetters[field](value);
                            setCurrentPage(1);
                        }}
                        onClear={resetArchiveFilters}
                    />
                )}
                {/* Preserve the existing panel outside the pilot. */}
                {activeTab === 'list61' && showFilters && !isMobile && !pilotLayout && (
                    <FiltersPanel
                        filterDateFrom={filterDateFrom}
                        filterDateTo={filterDateTo}
                        filterCustomsOffice={filterCustomsOffice}
                        filterCurrency={filterCurrency}
                        filterConsignor={filterConsignor}
                        filterConsignee={filterConsignee}
                        filterRepresentative={filterRepresentative}
                        filterCarrier={filterCarrier}
                        filterBank={filterBank}
                        filterContractHolder={filterContractHolder}
                        filterHSCode={filterHSCode}
                        filterDeclarationType={filterDeclarationType}
                        companyIds={sanitizedSelectedCompanyIds.length > 0 ? sanitizedSelectedCompanyIds : undefined}
                        suggestions={{
                            customsOffices: (serverStatistics?.topCustomsOffices || []).map((x: any) => String(x.office || '')).filter(Boolean),
                            consignors: (serverStatistics?.topConsignors || []).map((x: any) => String(x.name || '')).filter(Boolean),
                            consignees: (serverStatistics?.topConsignees || []).map((x: any) => String(x.name || '')).filter(Boolean),
                            representatives: (serverStatistics?.topRepresentatives || []).map((x: any) => String(x.name || '')).filter(Boolean),
                            carriers: (serverStatistics?.topCarriers || []).map((x: any) => String(x.name || '')).filter(Boolean),
                            banks: (serverStatistics?.topBanks || []).map((x: any) => String(x.name || '')).filter(Boolean),
                            contractHolders: (serverStatistics?.topContractHolders || []).map((x: any) => String(x.name || '')).filter(Boolean),
                            hsCodes: (serverStatistics?.topHSCodes || []).map((x: any) => String(x.code || '')).filter(Boolean),
                            declarationTypes: (serverStatistics?.topDeclarationTypes || []).map((x: any) => String(x.type || '')).filter(Boolean),
                        }}
                        setFilterDateFrom={(value) => {
                            setFilterDateFrom(value);
                            setCurrentPage(1);
                        }}
                        setFilterDateTo={(value) => {
                            setFilterDateTo(value);
                            setCurrentPage(1);
                        }}
                        setFilterCustomsOffice={(value) => {
                            setFilterCustomsOffice(value);
                            setCurrentPage(1);
                        }}
                        setFilterCurrency={(value) => {
                            setFilterCurrency(value);
                            setCurrentPage(1);
                        }}
                        setFilterConsignor={(value) => {
                            setFilterConsignor(value);
                            setCurrentPage(1);
                        }}
                        setFilterConsignee={(value) => {
                            setFilterConsignee(value);
                            setCurrentPage(1);
                        }}
                        setFilterRepresentative={(value) => {
                            setFilterRepresentative(value);
                            setCurrentPage(1);
                        }}
                        setFilterCarrier={(value) => {
                            setFilterCarrier(value);
                            setCurrentPage(1);
                        }}
                        setFilterBank={(value) => {
                            setFilterBank(value);
                            setCurrentPage(1);
                        }}
                        setFilterContractHolder={(value) => {
                            setFilterContractHolder(value);
                            setCurrentPage(1);
                        }}
                        setFilterHSCode={(value) => {
                            setFilterHSCode(value);
                            setCurrentPage(1);
                        }}
                        setFilterDeclarationType={(value) => {
                            setFilterDeclarationType(value);
                            setCurrentPage(1);
                        }}
                    />
                )}
            </div>

            {archiveLoadError && <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
                Не вдалося оновити список. Змініть фільтр або оновіть сторінку.
            </p>}
            {selectedIds.size > 0 && !selectedCompany && (
                <p role="status" className="text-sm text-slate-600 dark:text-slate-300">{selectedDeleteHint}</p>
            )}
            {/* Main List View */}
            {pilotLayout && !scopeRequired && !selectionPending && !isRestoringArchive && !archiveLoadError &&
                <p className={registerStyles.resultCount} role="status">{totalItems.toLocaleString('uk-UA')} декларацій · {sanitizedSelectedCompanyIds.length} компаній</p>}
            <div className={pilotLayout ? registerStyles.listSurface : "bg-white rounded-lg border border-slate-200"}>
                {scopeRequired ? (
                    <p role="status" className="px-4 py-6 text-sm text-slate-600">
                        {!companySelectionReady ? 'Завантажуємо список компаній…' : deleteCompanies.length
                            ? 'Оберіть компанії, щоб переглянути «Архів».'
                            : <>Немає доступних компаній. <Link className="underline" href="/dashboard/companies">Мої компанії</Link></>}
                    </p>
                ) : archiveReturnEnabled && isRestoringArchive ? (
                    <p role="status" className="p-4 text-sm text-slate-600 dark:text-slate-300">Відновлюємо сторінку архіву…</p>
                ) : selectionPending && !archiveLoadError ? (
                    <p role="status" className="p-4 text-sm text-slate-600 dark:text-slate-300">Завантажуємо декларації вибраних компаній…</p>
                ) : pilotLayout ? (
                    <ResponsivePilotView viewMode={viewMode} docs={paginatedDocs}
                        groups={groupByDate ? paginatedGroupedDocs : null}
                        selectedIds={selectedIds} selectAllRef={selectAllCheckboxRef}
                        allSelected={allSelected} selectAll={selectCurrentPage} selectOne={selectCurrentRow}
                        sortColumn={sortColumn} sortDirection={sortDirection} onSort={handleSort}
                        onDelete={deleteOne} canDelete={id => Boolean(rowCompany(id))} isDeleting={isDeleting} onOpenDetails={onOpenPilotDetails}
                        hideSortControls={isMobile} />
                ) : <>
                {viewMode === 'table' && (
                    <TableView
                        activeTab={activeTab}
                        sortedDocs={sortedDocs}
                        paginatedDocs={paginatedDocs}
                        paginatedGroupedDocs={paginatedGroupedDocs}
                        groupByDate={groupByDate}
                        useVirtualization={useVirtualization}
                        selectedIds={selectedIds}
                        selectAllCheckboxRef={selectAllCheckboxRef}
                        allSelected={allSelected}
                        handleSelectAll={selectCurrentPage}
                        handleSelectOne={selectCurrentRow}
                        handleSort={handleSort}
                        sortColumn={sortColumn}
                        sortDirection={sortDirection}
                        onPreview={openPreview}
                        onDelete={deleteOne} canDelete={id => Boolean(rowCompany(id))}
                        isDeleting={isDeleting}
                        declarations={declarations}
                        searchTerm={searchTerm}
                    />
                )}

                {/* Cards View */}
                {viewMode === 'cards' && (
                    <CardsView
                        activeTab={activeTab}
                        sortedDocs={sortedDocs}
                        paginatedDocs={paginatedDocs}
                        paginatedGroupedDocs={paginatedGroupedDocs}
                        groupByDate={groupByDate}
                        useVirtualization={useVirtualization}
                        selectedIds={selectedIds}
                        handleSelectOne={selectCurrentRow}
                        onPreview={openPreview}
                        declarations={declarations}
                    />
                )}

                {/* Compact List View */}
                {viewMode === 'compact' && (
                    <CompactView
                        pilotLayout={pilotLayout}
                        activeTab={activeTab}
                        sortedDocs={sortedDocs}
                        paginatedDocs={paginatedDocs}
                        paginatedGroupedDocs={paginatedGroupedDocs}
                        groupByDate={groupByDate}
                        useVirtualization={useVirtualization && !mobileFilterPilot}
                        selectedIds={selectedIds}
                        handleSelectOne={selectCurrentRow}
                        onPreview={openPreview}
                        onOpenDetails={mobileFilterPilot ? onOpenPilotDetails : undefined}
                        declarations={declarations}
                    />
                )}
                </>}
            </div>

            {/* Pagination */}
            {totalItems > 0 && !isRestoringArchive && (
                <div className={cn("flex flex-col sm:flex-row items-center justify-between gap-4 bg-white rounded-lg border border-slate-200 p-4",pilotLayout && registerStyles.pagination)}>
                    <div className="flex items-center gap-2">
                        <span className="text-sm text-slate-600">Показати:</span>
                        <select
                            value={itemsPerPage}
                            onChange={(e) => {
                                setItemsPerPage(Number(e.target.value));
                                setCurrentPage(1);
                            }}
                            className="px-3 py-1.5 text-sm font-medium text-slate-900 bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-brand-blue focus:border-transparent"
                        >
                            <option value={10}>10</option>
                            <option value={20}>20</option>
                            <option value={50}>50</option>
                            <option value={100}>100</option>
                        </select>
                        <span className="text-sm text-slate-600">на сторінку</span>
                    </div>

                    <div className="flex items-center gap-2">
                        <span className="text-sm text-slate-600">
                            Показано {startIndex + 1}-{Math.min(endIndex, totalItems)} з {totalItems}
                        </span>
                    </div>

                    {archiveFormPilot && isMobile ? (
                        <nav aria-label="Сторінки архіву" className="flex w-full items-center justify-center gap-2">
                            <Button type="button" variant="outline" className="h-11 w-11 shrink-0 p-0" aria-label="Попередня сторінка"
                                disabled={currentPage <= 1}
                                onClick={() => setCurrentPage(page => Math.max(1, page - 1))}>
                                <ChevronLeft aria-hidden="true" className="size-5" />
                            </Button>
                            <span className="min-w-0 px-1 text-center text-sm text-slate-700">Сторінка {currentPage} із {totalPages}</span>
                            <Button type="button" variant="outline" className="h-11 w-11 shrink-0 p-0" aria-label="Наступна сторінка"
                                disabled={currentPage >= totalPages}
                                onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}>
                                <ChevronRight aria-hidden="true" className="size-5" />
                            </Button>
                        </nav>
                    ) : <div className="flex items-center gap-1">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
                            disabled={currentPage === 1}
                            className="gap-1"
                        >
                            <ChevronLeft className="w-4 h-4" />
                            Попередня
                        </Button>

                        <div className="flex items-center gap-1">
                            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                                let pageNum: number;
                                if (totalPages <= 5) {
                                    pageNum = i + 1;
                                } else if (currentPage <= 3) {
                                    pageNum = i + 1;
                                } else if (currentPage >= totalPages - 2) {
                                    pageNum = totalPages - 4 + i;
                                } else {
                                    pageNum = currentPage - 2 + i;
                                }

                                return (
                                    <button
                                        key={pageNum}
                                        onClick={() => setCurrentPage(pageNum)}
                                        className={cn(
                                            "px-3 py-1.5 text-sm rounded-md transition-colors",
                                            currentPage === pageNum
                                                ? "bg-brand-blue text-white"
                                                : "bg-white text-slate-700 hover:bg-slate-100 border border-slate-300"
                                        )}
                                    >
                                        {pageNum}
                                    </button>
                                );
                            })}
                        </div>

                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setCurrentPage(Math.min(totalPages, currentPage + 1))}
                            disabled={currentPage === totalPages}
                            className="gap-1"
                        >
                            Наступна
                            <ChevronRight className="w-4 h-4" />
                        </Button>
                    </div>}
                </div>
            )}

            {pilotLayout && (
                <details className="rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900"
                    onToggle={event => setStatsExpanded(event.currentTarget.open)}>
                    <summary className="cursor-pointer px-4 py-3 font-semibold">Статистика вибірки</summary>
                    {statsExpanded && <div className="px-4 pb-4">
                        {selectionPending || isStatsLoading || (!serverStatistics && !statsError)
                            ? <p role="status">Завантажуємо статистику…</p>
                            : statsError ? <p role="alert">Не вдалося завантажити статистику.</p> : statsContent}
                    </div>}
                </details>
            )}

            {/* Quick Preview Modal */}
            <QuickPreviewModal
                previewDoc={previewDoc}
                activeTab={activeTab}
                onClose={() => setPreviewDoc(null)}
                onOpenDetails={mobileFilterPilot ? onOpenPilotDetails : undefined}
            />

            {/* Delete by Period Modal */}
            {/* Statistics Settings Modal */}
            <StatisticsSettingsModal
                isOpen={showStatsSettings}
                onClose={() => setShowStatsSettings(false)}
                statsSettings={statsSettings}
                isReady={statsSettingsReady}
                isLoading={statsSettingsLoading}
                isPersistent={statsSettingsPersistent}
                onLoad={loadStatsSettings}
                onSettingsChange={handleStatsSettingsChange}
            />


            <DeletePeriodModal
                isOpen={Boolean(validPeriodTarget)}
                companyName={validPeriodTarget?.name ?? ''}
                onClose={closePeriodDelete}
                deletePeriodFrom={deletePeriodFrom}
                deletePeriodTo={deletePeriodTo}
                onPeriodFromChange={setDeletePeriodFrom}
                onPeriodToChange={setDeletePeriodTo}
                onDelete={() => {
                    if (validPeriodTarget) void handleDeleteByPeriod(deletePeriodFrom, deletePeriodTo, validPeriodTarget, closePeriodDelete);
                }}
                isDeleting={isDeleting}
            />
        </div>
    );
}

