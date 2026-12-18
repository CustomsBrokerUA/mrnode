// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { getDashboardAnalytics } from '../analytics';

const m = vi.hoisted(() => ({ allowed: vi.fn(), dates: vi.fn(), db: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'fixture@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyWithAccess: async () => ({ success: true, companyId: 'header-company' }),
    filterAllowedCompanyIds: m.allowed,
}));
vi.mock('@/lib/report-dates-filters-pilot', () => ({ isReportDatesFiltersPilot: m.dates }));
vi.mock('@/lib/db', () => ({ db: { company: { findUnique: m.db } } }));

beforeEach(() => { vi.resetAllMocks(); });

it('rejects a partial reserve overview selection before reading reports, even with a valid header company', async () => {
    m.allowed.mockResolvedValue(['company-a']);
    expect(await getDashboardAnalytics({ companyIds: ['company-a', 'company-b'] })).toBeNull();
    expect(m.allowed).toHaveBeenCalledExactlyOnceWith(['company-a', 'company-b']);
    expect(m.dates).not.toHaveBeenCalled();
    expect(m.db).not.toHaveBeenCalled();
});

it.each([
    { ids: [''] },
    { ids: ['   '] },
    { ids: ['company-a', ' company-b'] },
])('does not fall back to the header for malformed explicit scope: $ids', async ({ ids }) => {
    expect(await getDashboardAnalytics({ companyIds: ids })).toBeNull();
    expect(m.allowed).not.toHaveBeenCalled();
    expect(m.dates).not.toHaveBeenCalled();
    expect(m.db).not.toHaveBeenCalled();
});
