// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { getDashboardAnalytics } from '@/actions/analytics';

const m = vi.hoisted(() => ({ rows: vi.fn(), totals: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'example@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyWithAccess: async () => ({ success: true, companyId: 'own' }),
    filterAllowedCompanyIds: async (ids: string[]) => ids.filter(x => ['own', 'client'].includes(x)),
}));
vi.mock('@/lib/report-dates-filters-pilot', () => ({ isReportDatesFiltersPilot: async () => false }));
vi.mock('@/lib/db', () => ({
    db: { company: { findUnique: async () => ({ syncSettings: { showEeDeclarations: false } }) } },
}));
vi.mock('@/lib/multi-company-archive', () => ({
    readMultiCompanyDashboardRows: m.rows, readMultiCompanyPeriodTotals: m.totals,
}));

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it('uses seven Kyiv calendar dates and the same authorized scope in both combined report windows', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-19T22:15:00.000Z')); // Already Nov 20 in Kyiv.
    m.rows.mockResolvedValue([{
        id: 'one', date: new Date('2026-11-20T23:59:59.999Z'),
        registeredDate: new Date('2026-11-21T00:00:00.000Z'),
        customsValue: 125, invoiceValueUah: 100, totalItems: 1,
    }]);
    m.totals.mockResolvedValue({ total: 0, totalCustomsValue: 0 });
    const report = await getDashboardAnalytics({
        preset: '7d', dateFrom: '2026-11-13T00:00:00.000Z', dateTo: '2026-11-19T23:59:59.999Z',
        companyIds: ['own', 'client', 'unrelated'],
    });
    const scope = { companyIds: ['own', 'client'], activeCompanyId: 'own', email: 'example@example.invalid', showEeDeclarations: false };
    expect(m.rows).toHaveBeenCalledExactlyOnceWith(scope, { from: new Date('2026-11-14'), to: new Date('2026-11-20T23:59:59.999Z') });
    expect(m.totals).toHaveBeenCalledExactlyOnceWith(scope, { from: new Date('2026-11-07'), to: new Date('2026-11-13T23:59:59.999Z') });
    expect(report).toMatchObject({
        total: 1, totalCustomsValue: 125, trendScope: 'selected',
        comparison: { countChange: null, valueChange: null, periods: { dateOnly: true } },
    });
    expect(report?.trends).toHaveLength(7);
    expect(report?.trends.at(-1)).toEqual({ date: '2026-11-20', count: 1, customsValue: 125 });
});

it('does not query a previous period for all-time or open-ended combined reports', async () => {
    m.rows.mockResolvedValue([]);
    expect(await getDashboardAnalytics({ companyIds: ['own', 'client'] })).toMatchObject({ comparison: null, trendScope: 'recent30' });
    expect(await getDashboardAnalytics({ companyIds: ['own', 'client'], dateFrom: '2026-11-20' })).toMatchObject({ comparison: null });
    expect(m.totals).not.toHaveBeenCalled();
});
