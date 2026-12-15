import type { MultiCompanyArchiveFilters, MultiCompanyArchiveScope } from '@/lib/multi-company-archive';
import { getArchiveDayBound } from '@/lib/report-periods';

type Row = {
    id: string; companyId: string; mrn: string; customsId: string; date: Date;
    summary: { registeredDate?: Date | null; [key: string]: unknown };
};

const fields = {
    representative: 'representativeName', carrier: 'carrierName', bank: 'bankName',
    customsOffice: 'customsOffice', consignor: 'senderName', consignee: 'recipientName',
    contractHolder: 'contractHolder',
} as const;
const contains = (value: unknown, term: string) =>
    typeof value === 'string' && value.toLowerCase().includes(term.toLowerCase());

// Fixture for the archive service boundary. Real query/filter coverage lives in isolated PostgreSQL tests.
export const archivePageFixture = (records: Row[]) => async (
    scope: MultiCompanyArchiveScope, filters: MultiCompanyArchiveFilters, fixedCalendar: boolean,
    column: string | null, direction: 'asc' | 'desc', skip: number, take: number,
) => {
    const start = filters.dateFrom && getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
    const end = filters.dateTo && getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
    const inPeriod = (date?: Date | null) => !!date && (!start || +date >= +start) && (!end || +date <= +end);
    const search = filters.searchTerm?.trim();
    const rows = records.filter(r => {
        const s = r.summary;
        return scope.companyIds.includes(r.companyId) &&
            (!scope.localAliasExcluded?.includes(r.id)) &&
            (!start && !end || inPeriod(r.date) || inPeriod(s.registeredDate)) &&
            (!filters.currency || filters.currency === 'all' || s.currency === filters.currency || s.invoiceCurrency === filters.currency) &&
            Object.entries(fields).every(([filter, field]) => {
                const value = filters[filter as keyof typeof fields];
                return !value || contains(s[field], value);
            }) &&
            (!search || [r.mrn, r.customsId, s.senderName, s.recipientName, s.contractHolder, s.customsOffice, s.declarationType]
                .some(value => contains(value, search)));
    });
    const dateOf = (r: Row) => +(r.summary.registeredDate ?? r.date);
    const sign = column && direction === 'asc' ? 1 : -1;
    rows.sort((a,b) => sign * (dateOf(a) - dateOf(b) || +a.date - +b.date) || a.id.localeCompare(b.id));
    return { total: rows.length, ids: rows.slice(skip, skip + take).map(r => r.id) };
};
