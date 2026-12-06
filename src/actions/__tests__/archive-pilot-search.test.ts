// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), count: vi.fn(), allowedCompanies: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'synthetic@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyWithAccess: async () => ({ success: true, companyId: 'company-a' }),
    filterAllowedCompanyIds: mocks.allowedCompanies,
}));
vi.mock('@/lib/db', () => ({ db: {
    company: { findUnique: async () => ({ syncSettings: { showEeDeclarations: false } }) },
    declaration: { findMany: mocks.findMany, count: mocks.count },
} }));

import { getDeclarationsPaginated } from '../declarations';

type Row = ReturnType<typeof makeRow>;
type Query = Record<string, any>;
const xmlFixture = '<ccd>' + 'x'.repeat(100_000) + '</ccd>';
const targetDate = new Date('2026-09-01T00:00:00Z');
const newerDate = new Date('2026-12-01T00:00:00Z');

function makeRow(id: string, data?: Partial<{
    companyId: string;
    mrn: string;
    customsId: string;
    date: Date;
    summary: Record<string, string | Date>;
}>) {
    return {
        id, companyId: data?.companyId ?? 'company-a', mrn: data?.mrn ?? id.toUpperCase(),
        customsId: data?.customsId ?? id.toUpperCase() + '-GUID', date: data?.date ?? targetDate,
        status: 'CLEARED', updatedAt: targetDate, xmlData: xmlFixture,
        hsCodes: [{ hsCode: '0101010101' }],
        summary: {
            registeredDate: targetDate, senderName: 'Постачальник', recipientName: 'Покупець',
            bankName: 'Банк один', representativeName: 'Представник', carrierName: 'Перевізник',
            contractHolder: 'Контрактотримач', customsOffice: 'UA100001', declarationType: 'ІМ 40 АА',
            ...data?.summary,
        },
    };
}

// Query-contract stub: Prisma-shaped predicates, sorting, paging and projection are applied in that order.
// Reversing tied inputs on each read simulates unspecified ordering if no unique last key is supplied.
function matches(actual: any, predicate: any): boolean {
    if (predicate === null || typeof predicate !== 'object') return actual === predicate;
    const { OR, AND, NOT, contains, mode, endsWith, in: inValues, gte, lte, some, ...fields } = predicate;
    if (OR && !OR.some((item: Query) => matches(actual, item))) return false;
    if (AND && !AND.every((item: Query) => matches(actual, item))) return false;
    if (NOT && matches(actual, NOT)) return false;
    if (contains !== undefined && (typeof actual !== 'string' || !(mode === 'insensitive'
        ? actual.toLowerCase().includes(contains.toLowerCase()) : actual.includes(contains)))) return false;
    if (endsWith !== undefined && (typeof actual !== 'string' || !actual.endsWith(endsWith))) return false;
    if (inValues && !inValues.includes(actual)) return false;
    if (gte !== undefined && !(actual >= gte)) return false;
    if (lte !== undefined && !(actual <= lte)) return false;
    if (some && (!Array.isArray(actual) || !actual.some((item) => matches(item, some)))) return false;
    return Object.entries(fields).every(([field, rule]) => matches(actual?.[field], rule));
}

function comparable(value: unknown): number | string {
    if (value instanceof Date) return value.getTime();
    return typeof value === 'string' || typeof value === 'number' ? value : '';
}

function useSyntheticDatabase(records: Row[]) {
    let read = 0;
    mocks.count.mockImplementation(async ({ where }) => records.filter((row) => matches(row, where)).length);
    mocks.findMany.mockImplementation(async ({ where, orderBy, skip, take, select }) => {
        const matchesInPrisma = records.filter((row) => matches(row, where));
        if (++read % 2 === 0) matchesInPrisma.reverse();
        const order = Array.isArray(orderBy) ? orderBy as Query[] : [orderBy];
        matchesInPrisma.sort((a, b) => {
            for (const item of order) {
                const [[key, sortValue]] = Object.entries(item);
                const nested = typeof sortValue === 'object' && sortValue !== null ? Object.entries(sortValue)[0] : null;
                const pick = (row: Row) => {
                    const value = row[key as keyof Row];
                    return comparable(nested && value && typeof value === 'object'
                        ? (value as Record<string, unknown>)[nested[0]] : value);
                };
                const left = pick(a);
                const right = pick(b);
                const comparison = left === right ? 0 : left > right ? 1 : left < right ? -1 : 0;
                if (comparison) return (nested?.[1] ?? sortValue) === 'asc' ? comparison : -comparison;
            }
            return 0;
        });
        return matchesInPrisma.slice(skip, skip + take).map((row) =>
            Object.fromEntries(Object.entries(select).filter(([, selected]) => selected).map(([key]) => [key, row[key as keyof Row]])));
    });
}

beforeEach(() => {
    vi.resetAllMocks();
    mocks.allowedCompanies.mockImplementation(async (ids: string[]) =>
        ids.filter((id) => ['company-a', 'company-b'].includes(id)));
});

describe('archive paginated search', () => {
    it('finds a match older than the newest 500 in the permitted company, before paging, without loading list61 XML', async () => {
        const newer = Array.from({ length: 650 }, (_, i) => makeRow(`recent-${i}`, { date: newerDate }));
        const target = makeRow('older-match', { summary: { senderName: 'Компанія ВІРНИЙ' } });
        const outside = makeRow('other-company-match', { companyId: 'outside', summary: { senderName: 'Компанія ВІРНИЙ' } });
        useSyntheticDatabase([...newer, target, outside]);

        const result = await getDeclarationsPaginated(1, 20, { searchTerm: '  вірний  ' }, null, 'desc', 'list61',
            ['company-a', 'outside']);

        expect(result.total).toBe(1);
        expect(result.declarations.map((row) => row.id)).toEqual(['older-match']);
        expect(result.declarations[0]).not.toHaveProperty('xmlData');
        const [{ where, select, take, skip }] = mocks.findMany.mock.calls[0]!;
        expect(mocks.count).toHaveBeenCalledExactlyOnceWith({ where });
        expect(select).toMatchObject({ xmlData: false, summary: true, hsCodes: { select: { hsCode: true } } });
        expect({ take, skip }).toEqual({ take: 20, skip: 0 });
    });

    it('keeps every match across four pages of more than 500 tied rows, with all filters and allowed companies', async () => {
        const ids = Array.from({ length: 605 }, (_, i) => `archive-${String(i).padStart(4, '0')}`);
        const makeMatching = (id: string, companyId = 'company-a') => makeRow(id, {
            companyId, mrn: 'SYNTHETIC-MATCH-' + id,
        });
        useSyntheticDatabase([
            ...ids.map((id, i) => makeMatching(id, i % 2 ? 'company-b' : 'company-a')),
            makeMatching('outside-match', 'outside'),
            makeRow('wrong-bank', { mrn: 'SYNTHETIC-MATCH-WRONG', summary: { bankName: 'Інший' } }),
            makeRow('excluded-ee', { mrn: 'SYNTHETIC-MATCH-EE', summary: { declarationType: 'ІМ 40 ЕЕ' } }),
        ]);

        const filters = { searchTerm: 'synthetic-match', bank: 'банк один', representative: 'представник', carrier: 'перевізник' };
        const pages = [];
        for (let page = 1; page <= 4; page++) {
            pages.push(await getDeclarationsPaginated(page, 200, filters, 'registeredDate', 'desc', 'list61',
                ['company-a', 'company-b', 'outside']));
        }
        expect(pages.map(({ totalPages, total, declarations }) => [totalPages, total, declarations.length]))
            .toEqual([[4, 605, 200], [4, 605, 200], [4, 605, 200], [4, 605, 5]]);
        expect(pages.flatMap(({ declarations }) => declarations.map(({ id }) => id))).toEqual(ids);
        expect(mocks.findMany.mock.calls.every(([query]) => query.select.xmlData === false)).toBe(true);
        expect(mocks.findMany.mock.calls.every(([query]) =>
            JSON.stringify(query.orderBy) === JSON.stringify([{ summary: { registeredDate: 'desc' } }, { date: 'desc' }, { id: 'asc' }]),
        )).toBe(true);
    });

    it('retains short-list XML and returns no rows when requested companies are all denied', async () => {
        useSyntheticDatabase([makeRow('row-a')]);
        const result = await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list60');
        expect(result.declarations[0]).toHaveProperty('xmlData', xmlFixture);
        expect(mocks.findMany.mock.calls[0]?.[0].orderBy).toEqual([{ date: 'desc' }, { id: 'asc' }]);
        mocks.findMany.mockClear();
        mocks.count.mockClear();
        expect(await getDeclarationsPaginated(1, 20, {}, null, 'desc', 'list61', ['outside'])).toMatchObject({
            declarations: [], total: 0, totalPages: 0,
        });
        expect(mocks.findMany).not.toHaveBeenCalled();
        expect(mocks.count).not.toHaveBeenCalled();
    });
});
