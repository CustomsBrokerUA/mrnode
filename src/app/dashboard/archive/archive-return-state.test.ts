import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    hasArchiveReturnOrigin,
    archiveCompanySelectionKey,
    rememberArchiveReturn,
    takeArchiveReturn,
    type ArchiveReturnState,
} from './archive-return-state';

const scope = { userId: 'account-1', companyId: 'company-1', selectionKey: archiveCompanySelectionKey('company-1', []) };
const saved: ArchiveReturnState = {
    query: {
        search: '26UA-EXAMPLE-042',
        filters: {
            dateFrom: '2026-11-01', dateTo: '2026-11-29', customsOffice: '', currency: 'USD',
            consignor: 'Приватна назва', consignee: '', representative: 'Брокер приклад', carrier: '',
            bank: '', contractHolder: '', hsCode: '2304', declarationType: 'ІМ 40 АА',
        },
        page: 5, pageSize: 50, sortColumn: 'invoiceValue', sortDirection: 'desc',
    },
    viewMode: 'table', groupByDate: true, showFilters: true, top: 734,
};

const archive = '/dashboard/archive';
function tab() {
    const nextState = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['archive'] };
    const history = {
        state: nextState as Record<string, unknown>,
        replaceState(value: Record<string, unknown>) { this.state = value; },
    };
    const view = {
        history,
        location: { pathname: archive },
        crypto: { randomUUID: vi.fn(() => '298d2117-5ad1-4b19-8aae-c60fb1a98755') },
    } as unknown as Pick<Window, 'history' | 'location' | 'crypto'>;
    return { view, history, nextState };
}

afterEach(() => vi.restoreAllMocks());

describe('archive Details → Back state', () => {
    it('keeps the history entry and exact query, page and scroll; does not persist private values into the browser entry', () => {
        const { view, nextState, history } = tab();
        rememberArchiveReturn(view, scope, 'record/1', saved);
        expect(history.state).toMatchObject(nextState);
        const historyJson = JSON.stringify(history.state);
        expect(historyJson).not.toContain(saved.query.search);
        expect(historyJson).not.toContain(saved.query.filters.consignor);
        expect(historyJson).not.toContain(scope.userId);
        expect(view.location.pathname).toBe(archive);
        const snapshotEntry = history.state;
        view.location.pathname = archive + '/record%2F1';
        history.state = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['details'] };
        expect(hasArchiveReturnOrigin(view)).toBe(true);
        expect(takeArchiveReturn(view, scope)).toBeNull();
        view.location.pathname = archive;
        history.state = snapshotEntry;
        expect(takeArchiveReturn(view, scope)).toEqual(saved);
        expect(history.state).toEqual(nextState);
        expect(takeArchiveReturn(view, scope)).toBeNull();
    });

    it('ordinary fresh archive visit does not restore; ordinary Details link to another record is not an archive return', () => {
        const { view } = tab();
        rememberArchiveReturn(view, scope, 'intended-record', saved);
        const fresh = tab();
        expect(takeArchiveReturn(fresh.view, scope)).toBeNull();
        fresh.view.location.pathname = archive + '/other-record';
        expect(hasArchiveReturnOrigin(fresh.view)).toBe(false);
    });

    it.each([
        { ...scope, userId: 'account-2' },
        { ...scope, companyId: 'company-2' },
        { ...scope, selectionKey: archiveCompanySelectionKey(scope.companyId, ['company-1','company-2']) },
        null,
    ])('never restores outside the original user and company, including disabled pilot (%j)', other => {
        const { view, nextState, history } = tab();
        rememberArchiveReturn(view, scope, 'record-1', saved);
        expect(takeArchiveReturn(view, other)).toBeNull();
        expect(history.state).toEqual(nextState);
        expect(takeArchiveReturn(view, scope)).toBeNull();
    });

    it('restores the same multi-company set regardless of order, but never a changed set', () => {
        const { view, history } = tab();
        const combined = { ...scope, selectionKey: archiveCompanySelectionKey(scope.companyId, ['company-1', 'company-2']) };
        const reordered = { ...scope, selectionKey: archiveCompanySelectionKey(scope.companyId, ['company-2', 'company-1', 'company-2']) };
        rememberArchiveReturn(view, combined, 'record-1', saved);
        expect(JSON.stringify(history.state)).not.toContain('company-2');
        expect(takeArchiveReturn(view, reordered)).toEqual(saved);
        rememberArchiveReturn(view, combined, 'record-1', saved);
        expect(takeArchiveReturn(view, scope)).toBeNull();
        expect(takeArchiveReturn(view, combined)).toBeNull();
    });

    it('discards an old return ticket', () => {
        const { view } = tab();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
        rememberArchiveReturn(view, scope, 'record-1', saved);
        clock.mockReturnValue(3_600_001);
        expect(takeArchiveReturn(view, scope)).toBeNull();
    });
});
