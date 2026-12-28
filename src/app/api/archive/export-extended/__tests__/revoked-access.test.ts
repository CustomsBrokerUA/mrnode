// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { GET } from '../route';

const state = vi.hoisted(() => ({
  allowed: true, reads: 0, revokeOnRead: 0,
  findMany: vi.fn(), getRate: vi.fn(),
}));
const companyId = 'synthetic-company';
const email = 'fixture@example.invalid';
const row = {
  id: 'synthetic-declaration', mrn: 'SYNTH-ONLY', customsId: 'synthetic-customs',
  status: 'CLEARED', xmlData: '<ccd/>',
};
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email } }) }));
vi.mock('@/lib/company-access', () => ({
  getActiveCompanyWithAccess: async () => ({ success: true, companyId }),
  filterAllowedCompanyIds: async (ids: string[]) => state.allowed ? ids.filter(id => id === companyId) : [],
}));
vi.mock('@/lib/db', () => ({ db: {
  company: { findUnique: async () => ({ syncSettings: {} }) },
  declaration: { findMany: state.findMany },
} }));
vi.mock('@/lib/local-alias-read-pilot', () => ({ readLocalAliasHiddenIds: async () => undefined }));
vi.mock('@/lib/archive-visibility', () => ({ archiveVisibleDeclaration: {} }));
vi.mock('@/lib/multi-company-archive', () => ({
  multiCompanyHydrationFilter: (scope: { companyIds: string[]; email: string }) => ({
    companyId: { in: scope.companyIds },
    company: { deletedAt: null, userCompanies: { some: { isActive: true, user: { email: scope.email } } } },
  }),
  readMultiCompanyExportIds: async () => [row.id],
}));
vi.mock('@/lib/archive-party-filters', () => ({
  getArchivePartySummaryFilters: () => ({}), readArchivePartyQueryParams: () => ({}),
}));
vi.mock('@/lib/archive-company-link', () => ({ readArchiveCompanyLink: (ids: string[]) => ids }));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormContext: async () => null }));
vi.mock('@/lib/archive-form-pilot', () => ({ isArchiveFormRolloutEnabled: () => false }));
vi.mock('@/lib/report-dates-filters-pilot', () => ({ useFixedArchiveCalendar: async () => true }));
vi.mock('@/lib/report-periods', () => ({ getArchiveDayBound: () => new Date(0) }));
vi.mock('@/lib/xml-mapper', () => ({ mapXmlToDeclaration: () => ({ header: { exchangeRate: 1 }, goods: [] }) }));
vi.mock('@/lib/customs-value-usd-kg', () => ({
  getCustomsValueUsdPerKg: () => null, getDeclarationRateDate: () => '20261228',
}));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: state.getRate }));

beforeEach(() => {
  state.allowed = true;
  state.reads = 0;
  state.revokeOnRead = 0;
  state.getRate.mockReset().mockResolvedValue(40);
  state.findMany.mockReset().mockImplementation(async ({ cursor }) => {
    state.reads++;
    // Simulate revocation after the database has returned its snapshot.
    const rows = cursor ? [] : [row];
    if (state.revokeOnRead === state.reads) state.allowed = false;
    // The test verifies that every actual read is constrained by current membership.
    return rows;
  });
});

const request = (query = '') => new Request('http://localhost/api/archive/export-extended?columns=mrn&columnOrder=mrn' + query);
function expectMembershipFilter() {
  expect(state.findMany).toHaveBeenCalled();
  for (const [{ where }] of state.findMany.mock.calls) {
    expect(where).toMatchObject({
      companyId: { in: [companyId] },
      company: { deletedAt: null, userCompanies: { some: { isActive: true, user: { email } } } },
    });
  }
}

it('retains valid legacy downloads and checks membership inside every read', async () => {
  const response = await GET(request());
  expect(response.status).toBe(200);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await response.arrayBuffer());
  expect(book.worksheets[0].getCell('A2').value).toBe(row.mrn);
  expectMembershipFilter();
});

it.each(['', '&preview=1'])('denies legacy response if membership is revoked during the scan (%s)', async (query) => {
  state.revokeOnRead = 1;
  const response = await GET(request(query));
  expect(response.status).toBe(403);
  expect(response.headers.get('Content-Disposition')).toBeNull();
  expectMembershipFilter();
});

it('aborts the legacy download if membership is revoked during the workbook read', async () => {
  state.revokeOnRead = 3; // two scan reads, then first workbook batch
  const response = await GET(request());
  expect(response.status).toBe(200);
  await expect(response.arrayBuffer()).rejects.toThrow();
  expectMembershipFilter();
});

it('aborts instead of emitting a row after an asynchronous rate lookup during revocation', async () => {
  state.getRate.mockImplementation(async () => { state.allowed = false; return 40; });
  const response = await GET(request());
  expect(response.status).toBe(200);
  await expect(response.arrayBuffer()).rejects.toThrow();
  expectMembershipFilter();
});
