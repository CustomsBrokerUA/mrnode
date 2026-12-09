import type { SortColumn, SortDirection, ViewMode } from './types';

const archivePath = '/dashboard/archive';
const historyKey = '__mrnodeArchiveReturn';
const maxAge = 60 * 60 * 1000;

export type ArchiveReturnScope = { userId: string; companyId: string };

export type ArchiveReturnQuery = {
    search: string;
    filters: {
        dateFrom: string; dateTo: string; customsOffice: string; currency: string;
        consignor: string; consignee: string; representative: string; carrier: string;
        bank: string; contractHolder: string; hsCode: string; declarationType: string;
    };
    page: number;
    pageSize: number;
    sortColumn: SortColumn | null;
    sortDirection: SortDirection;
};

export type ArchiveReturnState = {
    query: ArchiveReturnQuery;
    viewMode: ViewMode;
    groupByDate: boolean;
    showFilters: boolean;
    top: number;
};

type Stored = { token: string; detailPath: string; scope: ArchiveReturnScope; value: ArchiveReturnState; createdAt: number };
type Browser = Pick<Window, 'history' | 'location' | 'crypto'>;

// Deliberately ephemeral. Search terms and filters never enter history state,
// the URL, analytics, sessionStorage, or localStorage.
let pending: Stored | null = null;

const sameScope = (a: ArchiveReturnScope, b: ArchiveReturnScope) =>
    a.userId === b.userId && a.companyId === b.companyId;
const isArchive = (browser: Browser) => browser.location.pathname.replace(/\/$/, '') === archivePath;

export function rememberArchiveReturn(browser: Browser, scope: ArchiveReturnScope, detailId: string, value: ArchiveReturnState) {
    if (!scope.userId || !scope.companyId || !isArchive(browser)) return;
    try {
        const token = browser.crypto.randomUUID();
        browser.history.replaceState({ ...browser.history.state, [historyKey]: token }, '');
        pending = { token, detailPath: `${archivePath}/${encodeURIComponent(detailId)}`, scope, value, createdAt: Date.now() };
    } catch {
        // Back still works normally if the browser disallows history-state writes.
        pending = null;
    }
}

/** True only for the same-tab Details navigation started from the archive. */
export function hasArchiveReturnOrigin(browser: Pick<Window, 'location'>) {
    return !!pending && Date.now() - pending.createdAt <= maxAge &&
        browser.location.pathname.replace(/\/$/, '') === pending.detailPath;
}

export function takeArchiveReturn(browser: Browser, scope: ArchiveReturnScope | null, selectionEligible: boolean) {
    if (!isArchive(browser)) return null;
    if (pending && (!scope || !sameScope(pending.scope, scope) || Date.now() - pending.createdAt > maxAge)) {
        pending = null;
    }
    const currentState = browser.history.state;
    const token = currentState?.[historyKey];
    if (typeof token !== 'string') return null;
    // Strip only our marker, preserving Next's internal state.
    try {
        const { [historyKey]: _returnToken, ...rest } = currentState;
        browser.history.replaceState(rest, '');
    } catch { /* snapshot is still one-use */ }
    if (!pending || pending.token !== token) return null;
    const { value } = pending;
    pending = null;
    return selectionEligible ? value : null;
}

export function isStoredCompanySelectionEligible(value: string | null, activeCompanyId: string) {
    if (!value) return true;
    try {
        const parsed = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object') return false;
        if (parsed.mode === 'active' || !parsed.mode) return true;
        return parsed.mode === 'selected' && Array.isArray(parsed.selectedCompanyIds) &&
            parsed.selectedCompanyIds.length === 1 && parsed.selectedCompanyIds[0] === activeCompanyId;
    } catch {
        return false;
    }
}
