// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { getDeclarationsPaginated } from '@/actions/declarations';
import { setArchivePartyQueryParams } from '@/lib/archive-party-filters';
import { GET } from '../route';
import { archivePageFixture } from './archive-page-fixture';

const mocks = vi.hoisted(() => ({
    findMany: vi.fn(),
    count: vi.fn(),
    getRate: vi.fn(),
    archivePage: vi.fn(),
}));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { email: 'test@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyWithAccess: async () => ({ success: true, companyId: 'synthetic-company' }),
    filterAllowedCompanyIds: async (ids: string[]) => ids.filter((id) => id === 'synthetic-company'),
}));
vi.mock('@/lib/multi-company-archive', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/multi-company-archive')>(),
    readCompanyScopedArchivePage: mocks.archivePage,
}));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: mocks.getRate }));
vi.mock('@/lib/db', () => ({
    db: {
        company: { findUnique: async () => ({ syncSettings: { showEeDeclarations: true } }) },
        declaration: mocks,
    },
}));

type SummaryField = 'representativeName' | 'carrierName' | 'bankName';
type Where = {
    companyId?: string;
    AND?: Array<{
        companyId?: string;
        summary?: Partial<Record<SummaryField, { contains: string; mode: string }>>;
    }>;
};

function declaration(num: number, representativeName: string, carrierName: string, bankName: string, otherCompany = false) {
    const id = `SYNTH-${num.toString().padStart(3, '0')}`;
    const value = num * 100;
    return {
        id,
        mrn: id,
        customsId: id,
        status: 'CLEARED',
        date: new Date(num * 1000),
        companyId: otherCompany ? 'other-company' : 'synthetic-company',
        summary: { representativeName, carrierName, bankName },
        xmlData: `<ccd><ccd_22_01>UAH</ccd_22_01><ccd_23_01>1</ccd_23_01><ccd_goods><ccd_32_01>1</ccd_32_01><ccd_42_01>${value}</ccd_42_01></ccd_goods></ccd>`,
    };
}

function useSyntheticDatabase(records: ReturnType<typeof declaration>[]) {
    mocks.archivePage.mockImplementation(archivePageFixture(records));
    const select = (where: Omit<Where, 'companyId'> & { id?: { in: string[] }; companyId?: { in: string[] } | string }) => {
        if (where.id?.in) {
            const ids = new Set(where.id.in);
            const companyIds = typeof where.companyId === 'object' ? where.companyId.in : [where.companyId];
            return records.filter(row => ids.has(row.id) && companyIds.includes(row.companyId));
        }
        const company = typeof where.companyId === 'string' ? where.companyId : where.AND?.find((condition) => condition.companyId)?.companyId;
        const predicates = where.AND?.flatMap(({ summary }) => Object.entries(summary ?? {})) ?? [];
        return records.filter((record) =>
            record.companyId === company && predicates.every(([key, { contains, mode }]) => {
                const value = record.summary[key as SummaryField];
                return mode === 'insensitive' ? value.toLowerCase().includes(contains.toLowerCase()) : value.includes(contains);
            }),
        ).sort((a, b) => b.date.getTime() - a.date.getTime());
    };
    mocks.findMany.mockImplementation(async ({ where, take, skip = 0, cursor }) => {
        const rows = select(where);
        const start = cursor ? rows.findIndex((row) => row.id === cursor.id) + skip : skip;
        return rows.slice(start, take === undefined ? undefined : start + take);
    });
    mocks.count.mockImplementation(async ({ where }) => select(where).length);
}

beforeEach(() => useSyntheticDatabase([
    declaration(1, 'ALPHA Co', 'RED Transport', 'ONE Bank'),
    declaration(2, 'ALPHA Co', 'BLUE Transport', 'TWO Bank'),
    declaration(3, 'BETA Co', 'RED Transport', 'TWO Bank'),
    declaration(4, 'BETA Co', 'BLUE Transport', 'ONE Bank'),
    declaration(5, 'ALPHA Co', 'RED Transport', 'ONE Bank', true),
]));

async function exportWorkbook(filters: Parameters<typeof setArchivePartyQueryParams>[1]) {
    const params = new URLSearchParams({ columns: 'mrn,goodsInvoiceValueUah', columnOrder: 'mrn,goodsInvoiceValueUah' });
    setArchivePartyQueryParams(params, filters);
    const response = await GET(new Request(`http://localhost/api/archive/export-extended?${params}`));
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(response.headers.get('Content-Disposition')).toMatch(/\.xlsx$/);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    const sheet = workbook.worksheets[0];
    expect(sheet.getCell('A1').value).toBe('Номер МРН');
    expect(sheet.getCell('B1').value).toBe('Фактурна вартість в грн');
    const rows: Array<{ mrn: string; value: number }> = [];
    sheet.eachRow((row, rowNumber) => {
        if (rowNumber > 1) rows.push({ mrn: String(row.getCell(1).value), value: Number(row.getCell(2).value) });
    });
    return rows;
}

it.each([
    ['representative', { representative: 'alpha' }, [2, 1]],
    ['carrier', { carrier: 'red' }, [3, 1]],
    ['bank', { bank: 'one' }, [4, 1]],
    ['intersection', { representative: 'alpha', carrier: 'red', bank: 'one' }, [1]],
    ['no filters', {}, [4, 3, 2, 1]],
    ['no matching rows', { bank: 'missing' }, []],
] as const)('exports the same declarations as the archive: %s', async (_name, filters, ids) => {
    const expected = ids.map((id) => ({ mrn: `SYNTH-00${id}`, value: id * 100 }));
    const archive = await getDeclarationsPaginated(1, 20, filters, null, 'desc', 'list61');
    expect(archive.total).toBe(expected.length);
    expect(archive.declarations.map((row) => row.mrn)).toEqual(expected.map(({ mrn }) => mrn));
    expect(await exportWorkbook(filters)).toEqual(expected);
});

it('includes every matching archive page across XLSX cursor batches', async () => {
    const matching = Array.from({ length: 205 }, (_, i) => declaration(i + 1, 'ALPHA Co', 'RED Transport', 'ONE Bank'));
    useSyntheticDatabase([...matching, declaration(206, 'BETA Co', 'RED Transport', 'ONE Bank'), declaration(207, 'ALPHA Co', 'RED Transport', 'ONE Bank', true)]);

    const filters = { representative: 'alpha', carrier: 'red', bank: 'one' };
    const firstPage = await getDeclarationsPaginated(1, 200, filters, null, 'desc', 'list61');
    const secondPage = await getDeclarationsPaginated(2, 200, filters, null, 'desc', 'list61');
    expect(firstPage.total).toBe(205);
    expect(secondPage.declarations).toHaveLength(5);
    const rows = await exportWorkbook(filters);
    expect(rows.map(({ mrn }) => mrn)).toEqual([...firstPage.declarations, ...secondPage.declarations].map((row) => row.mrn));
    expect(rows.reduce((total, { value }) => total + value, 0)).toBe(2_111_500);
});

it('exports date-specific dollar calculations and leaves unavailable values empty', async () => {
    const invoiceDay = '20261130';
    const weekendDay = '20261129';
    const outageDay = '20261128';
    const unavailable = declaration(1, 'ALPHA Co', 'RED Transport', 'ONE Bank');
    const sunday = declaration(2, 'ALPHA Co', 'RED Transport', 'ONE Bank');
    const anotherSunday = declaration(3, 'ALPHA Co', 'RED Transport', 'ONE Bank');
    const withoutDate = declaration(4, 'ALPHA Co', 'RED Transport', 'ONE Bank');
    for (const [record, rateDate] of [[unavailable, outageDay], [sunday, weekendDay], [anotherSunday, weekendDay], [withoutDate, '']] as const) {
        const goods = '<ccd_goods><ccd_32_01>1</ccd_32_01><ccd_38_01>100</ccd_38_01><ccd_45_01>8000</ccd_45_01><ccd_42_01>8000</ccd_42_01></ccd_goods>';
        const second = '<ccd_goods><ccd_32_01>2</ccd_32_01><ccd_38_01>200</ccd_38_01><ccd_45_01>24000</ccd_45_01></ccd_goods>';
        const rateDates = rateDate && `<ccd_22_date>${invoiceDay}</ccd_22_date><ccd_registered>${invoiceDay}T000001</ccd_registered>`;
        record.xmlData = JSON.stringify({
            data60_1: { ccd: { ccd_22_date: rateDate } },
            data61_1: `<ccd>${rateDates}<ccd_22_01>UAH</ccd_22_01><ccd_23_01>1</ccd_23_01>${goods}${record === sunday ? second : ''}</ccd>`,
        });
    }
    useSyntheticDatabase([unavailable, sunday, anotherSunday, withoutDate]);
    mocks.getRate.mockReset().mockImplementation(async (date: string) => date === weekendDay ? 40 : null);
    const params = new URLSearchParams({ columns: 'mrn,goodsInvoiceValueUsd', columnOrder: 'mrn,goodsInvoiceValueUsd' });
    const response = await GET(new Request(`http://localhost/api/archive/export-extended?${params}`));
    expect(response.status).toBe(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    const sheet = workbook.worksheets[0];
    const positions = ['Курс дол', 'Митна вартість в дол', 'Митна вартість в дол за кг нетто'].map(title => {
        const col = sheet.getRow(1).findCell((sheet.getRow(1).values as string[]).indexOf(title));
        expect(col?.value).toBe(title);
        return Number(col!.col);
    });
    const rateCells = (record: typeof sunday) => {
        const result: ExcelJS.CellValue[][] = [];
        sheet.eachRow(row => {
            if (row.getCell(1).value === record.mrn) result.push([row.getCell(2).value, ...positions.map(col => row.getCell(col).value)]);
        });
        return result;
    };
    expect(rateCells(sunday)).toEqual([[200, 40, 200, 2], [0, 40, 600, 3]]);
    expect(rateCells(anotherSunday)).toEqual([[200, 40, 200, 2]]);
    expect(rateCells(unavailable)).toEqual([[null, null, null, null]]);
    expect(rateCells(withoutDate)).toEqual([[null, null, null, null]]);
    expect(mocks.getRate.mock.calls).toEqual([
        [weekendDay, { fallbackToCurrent: false }],
        [outageDay, { fallbackToCurrent: false }],
    ]);
});
