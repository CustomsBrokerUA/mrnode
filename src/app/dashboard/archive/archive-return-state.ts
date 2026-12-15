import type { SortColumn, SortDirection, ViewMode } from './types';

const archivePath = '/dashboard/archive';
const historyKey = '__mrnodeArchiveReturn';
const maxAge = 60 * 60 * 1000;

export type ArchiveReturnScope = { userId: string; companyId: string; selectionKey: string };

export function archiveCompanySelectionKey(activeCompanyId: string, companyIds: readonly string[]) {
    const ids = [...new Set(companyIds.map(id => id.trim()).filter(Boolean))].sort();
    return JSON.stringify(ids.length > 0 ? ids : activeCompanyId ? [activeCompanyId] : []);
}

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
    anchor?: { id: string; offset: number };
};

type Stored = { token: string; detailPath: string; scope: ArchiveReturnScope; value: ArchiveReturnState; createdAt: number };
type Browser = Pick<Window, 'history' | 'location' | 'crypto'>;

// Deliberately ephemeral. Search terms and filters never enter history state,
// the URL, analytics, sessionStorage, or localStorage.
let pending: Stored | null = null;

const sameScope = (a: ArchiveReturnScope, b: ArchiveReturnScope) =>
    a.userId === b.userId && a.companyId === b.companyId && a.selectionKey === b.selectionKey;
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

/** Recover the chosen company filter only for the same marked, same-tab history entry.
 * The archive must revalidate every returned ID before restoring the query.
 */
export function readArchiveReturnCompanies(browser: Browser, owner: Pick<ArchiveReturnScope, 'userId' | 'companyId'>): string[] | null {
    if (!isArchive(browser) || !pending || pending.token !== browser.history.state?.[historyKey] ||
        pending.scope.userId !== owner.userId || pending.scope.companyId !== owner.companyId ||
        Date.now() - pending.createdAt > maxAge) return null;
    return JSON.parse(pending.scope.selectionKey) as string[];
}

export function takeArchiveReturn(browser: Browser, scope: ArchiveReturnScope | null) {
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
    return value;
}
