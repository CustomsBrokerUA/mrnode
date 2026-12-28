import { readLocalAliasHiddenIds } from '@/lib/local-alias-read-pilot';
import { archiveVisibleDeclaration } from "@/lib/archive-visibility";
import type { Prisma } from "@prisma/client";
import { multiCompanyHydrationFilter, readMultiCompanyExportIds } from "@/lib/multi-company-archive";
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getArchivePartySummaryFilters, readArchivePartyQueryParams } from '@/lib/archive-party-filters';
import { filterAllowedCompanyIds, getActiveCompanyWithAccess } from '@/lib/company-access';
import { readArchiveCompanyLink } from '@/lib/archive-company-link';
import { getArchiveFormContext } from '@/lib/archive-form-pilot-access';
import { isArchiveFormRolloutEnabled } from '@/lib/archive-form-pilot';
import { useFixedArchiveCalendar } from '@/lib/report-dates-filters-pilot';
import { getArchiveDayBound } from '@/lib/report-periods';
import { mapXmlToDeclaration } from '@/lib/xml-mapper';
import { getCustomsValueUsdPerKg, getDeclarationRateDate } from '@/lib/customs-value-usd-kg';
import { getUSDExchangeRateForDate } from '@/lib/nbu-api';
import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import { PassThrough, Readable } from 'node:stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type DeclPaymentScanRow = {
  id: string;
  xmlData: string | null;
};

type DeclWriteRow = {
  id: string;
  customsId: string | null;
  mrn: string | null;
  status: string;
  xmlData: string | null;
};

type RawData60 = {
  guid?: string;
  MRN?: string;
  ccd_registered?: string;
  ccd_status?: string;
  ccd_type?: string;
  trn_all?: any;
  ccd_07_01?: string;
  ccd_07_02?: string;
  ccd_07_03?: string;
  ccd_01_01?: string;
  ccd_01_02?: string;
  ccd_01_03?: string;
};

function parseRawData60FromXmlData(xmlData: string | null | undefined): RawData60 | null {
  if (!xmlData) return null;
  const trimmed = xmlData.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const data60 = parsed && typeof parsed === 'object' ? (parsed as any).data60_1 : null;
      if (data60 && typeof data60 === 'object') {
        return {
          guid: data60.guid,
          MRN: data60.MRN,
          ccd_registered: data60.ccd_registered,
          ccd_status: data60.ccd_status,
          ccd_type: data60.ccd_type,
          trn_all: data60.trn_all,
          ccd_07_01: data60.ccd_07_01,
          ccd_07_02: data60.ccd_07_02,
          ccd_07_03: data60.ccd_07_03,
          ccd_01_01: data60.ccd_01_01,
          ccd_01_02: data60.ccd_01_02,
          ccd_01_03: data60.ccd_01_03,
        };
      }
    } catch {
      return null;
    }
  }

  return null;
}

function getMDNumber(rawData: RawData60 | null, mrn: string | null): string {
  if (rawData?.MRN) return String(rawData.MRN);
  if (mrn) return mrn;
  if (rawData?.ccd_07_01 && rawData?.ccd_07_02 && rawData?.ccd_07_03) {
    const part3 = String(rawData.ccd_07_03).padStart(6, '0');
    return `${rawData.ccd_07_01} / ${rawData.ccd_07_02} / ${part3}`;
  }
  return '---';
}

function getStatusText(rawData: RawData60 | null, docStatus: string): string {
  const status = rawData?.ccd_status || docStatus;
  if (status === 'R') return 'Оформлена';

  const statusLabels: Record<string, string> = {
    CLEARED: 'Оформлено',
    PROCESSING: 'В роботі',
    REJECTED: 'Помилка',
  };

  return statusLabels[docStatus] || status;
}

function findDocumentInfo(mappedData: any, goodsIndex: number | null, codes: number[]) {
  const codesStr = codes.map(String);

  if (goodsIndex !== null && mappedData?.goods) {
    const goods: any[] = Array.isArray(mappedData.goods) ? mappedData.goods : [];
    const good = goods.find((g: any) => (g?.index || 0) === goodsIndex || goods.indexOf(g) + 1 === goodsIndex);
    if (good?.docs && Array.isArray(good.docs)) {
      const found = good.docs.find((d: any) => codesStr.includes(String(d?.code)));
      if (found) return { number: found.name || '---', date: found.dateBeg || '---' };
    }
  }

  if (mappedData?.documents && Array.isArray(mappedData.documents)) {
    const found = mappedData.documents.find((d: any) => codesStr.includes(String(d?.type)));
    if (found) return { number: found.number || '---', date: found.date || '---' };
  }

  return { number: '---', date: '---' };
}

function formatGoodsPayments(goods: any): string {
  const payments = Array.isArray(goods?.payments) ? goods.payments : [];
  if (payments.length === 0) return '---';

  const allowedMethods = new Set(['1', '2', '70', '71', '72', '99']);

  return payments
    .map((p: any) => {
      const code = String(p?.code || '').trim();
      const ch = String(p?.char || '').trim();
      const method = String(p?.method ?? '').trim();
      if (!allowedMethods.has(method)) return '';

      const sumRaw = p?.sum;
      const num = typeof sumRaw === 'number' ? sumRaw : Number(sumRaw || 0);
      const sum = Number.isFinite(num) ? num : 0;
      const signed = method === '99' ? -Math.abs(sum) : sum;

      return `${code || ''} ${ch || ''}: ${signed.toLocaleString('uk-UA')}`.trim();
    })
    .filter(Boolean)
    .join('; ');
}

function getXmlData61_1(xmlData: string | null | undefined): string | null {
  if (!xmlData) return null;
  const trimmed = xmlData.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && (parsed as any).data61_1) {
        return String((parsed as any).data61_1);
      }
      return null;
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith('<') || trimmed.startsWith('<?xml')) {
    return xmlData;
  }

  return null;
}

function readExportDetails(xmlData: string | null) {
  const xml61 = getXmlData61_1(xmlData);
  if (!xml61) return null;
  try {
    return mapXmlToDeclaration(xml61);
  } catch {
    return null;
  }
}

function formatDateForExport(value: unknown): string {
  if (!value) return '---';
  try {
    if (value instanceof Date) return value.toLocaleString('uk-UA');
    const s = String(value);

    const match = s.match(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})/);
    if (match) {
      const [, year, month, day, hour, minute, second] = match;
      const d = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}`);
      return d.toLocaleString('uk-UA');
    }

    const iso = new Date(s);
    if (!Number.isNaN(iso.getTime())) return iso.toLocaleString('uk-UA');

    return s;
  } catch {
    return String(value);
  }
}

function getQueryStringParam(url: URL, key: string): string {
  const v = url.searchParams.get(key);
  return (v || '').trim();
}

function getQueryStringParams(url: URL, key: string): string[] {
  const raw = url.searchParams.getAll(key);
  const split = raw.flatMap((v) => String(v || '').split(','));
  return split.map((x) => x.trim()).filter(Boolean);
}

async function getShowEeDeclarationsForCompany(companyId: string): Promise<boolean> {
  try {
    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { syncSettings: true },
    });
    return (company?.syncSettings as any)?.showEeDeclarations === true;
  } catch {
    return false;
  }
}

function buildWhere(params: {
  companyIds: string[];
  showEeDeclarations: boolean;
  fixedCalendar: boolean;
  filters: ReturnType<typeof readArchivePartyQueryParams> & {
    dateFrom?: string;
    dateTo?: string;
    customsOffice?: string;
    currency?: string;
    consignor?: string;
    consignee?: string;
    contractHolder?: string;
    hsCode?: string;
    declarationType?: string;
    searchTerm?: string;
  };
}): any {
  const { companyIds, showEeDeclarations, filters, fixedCalendar } = params;

  const where: any = {
    companyId: companyIds.length === 1 ? companyIds[0] : { in: companyIds },
  };

  const andConditions: any[] = [archiveVisibleDeclaration];

  if (!showEeDeclarations) {
    andConditions.push({
      NOT: {
        summary: {
          declarationType: {
            endsWith: 'ЕЕ',
          },
        },
      },
    });
  }

  if (filters.dateFrom || filters.dateTo) {
    const dateFilter: any = {};
    const summaryDateFilter: any = {};

    if (filters.dateFrom) {
      const fromDate = getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
      dateFilter.gte = fromDate;
      summaryDateFilter.gte = fromDate;
    }

    if (filters.dateTo) {
      const toDate = getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
      dateFilter.lte = toDate;
      summaryDateFilter.lte = toDate;
    }

    andConditions.push({
      OR: [{ date: dateFilter }, { summary: { registeredDate: summaryDateFilter } }],
    });
  }

  const summaryFilters: any = getArchivePartySummaryFilters(filters);

  if (filters.customsOffice) {
    summaryFilters.customsOffice = { contains: filters.customsOffice, mode: 'insensitive' as const };
  }

  if (filters.currency && filters.currency !== 'all') {
    andConditions.push({
      OR: [{ summary: { currency: filters.currency } }, { summary: { invoiceCurrency: filters.currency } }],
    });
  }

  if (filters.consignor) {
    summaryFilters.senderName = { contains: filters.consignor, mode: 'insensitive' as const };
  }

  if (filters.consignee) {
    summaryFilters.recipientName = { contains: filters.consignee, mode: 'insensitive' as const };
  }

  if (filters.contractHolder) {
    summaryFilters.contractHolder = { contains: filters.contractHolder, mode: 'insensitive' as const };
  }

  if (filters.hsCode) {
    andConditions.push({
      hsCodes: {
        some: {
          hsCode: { contains: filters.hsCode, mode: 'insensitive' as const },
        },
      },
    });
  }

  if (filters.declarationType) {
    const types = filters.declarationType
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (types.length > 0) {
      summaryFilters.declarationType = { in: types };
    }
  }

  if (Object.keys(summaryFilters).length > 0) {
    andConditions.push({ summary: summaryFilters });
  }

  if (filters.searchTerm) {
    const searchTerm = filters.searchTerm.trim();
    andConditions.push({
      OR: [
        { mrn: { contains: searchTerm, mode: 'insensitive' as const } },
        { customsId: { contains: searchTerm, mode: 'insensitive' as const } },
        { summary: { senderName: { contains: searchTerm, mode: 'insensitive' as const } } },
        { summary: { recipientName: { contains: searchTerm, mode: 'insensitive' as const } } },
        { summary: { contractHolder: { contains: searchTerm, mode: 'insensitive' as const } } },
        { summary: { customsOffice: { contains: searchTerm, mode: 'insensitive' as const } } },
        { summary: { declarationType: { contains: searchTerm, mode: 'insensitive' as const } } },
      ],
    });
  }

  if (andConditions.length > 0) {
    const companyFilter = companyIds.length === 1 ? { companyId: companyIds[0] } : { companyId: { in: companyIds } };

    where.AND = [companyFilter, ...andConditions];
    delete where.companyId;
  }

  return where;
}

export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user?.email) {
    return new Response('Unauthorized', { status: 401 });
  }

  const url = new URL(req.url);
  const independent = url.searchParams.get('scope') === 'selected';
  if (independent && !isArchiveFormRolloutEnabled()) return new Response('Not found', { status: 404 });
  const access = independent ? null : await getActiveCompanyWithAccess();
  if (!independent && (!access?.success || !access.companyId)) {
    return new Response('No active company', { status: 403 });
  }
  const headerCompanyId = independent ? '' : access!.companyId!;

  const debug = url.searchParams.get('debug') === '1';
  const previewOnly = url.searchParams.get('preview') === '1';
  const expectedCounts = url.searchParams.get('expectedCounts');
  const expectedSelection = url.searchParams.get('expectedSelection');
  const previewFlow = previewOnly || expectedCounts !== null;
  if (expectedSelection !== null && expectedCounts === null) {
    return new Response('Missing preview confirmation', { status: 400 });
  }

  const rawRequested = getQueryStringParams(url, 'companyIds');
  const requestedIds = independent ? readArchiveCompanyLink(rawRequested) : rawRequested;
  if (!requestedIds || (independent && !requestedIds.length)) {
    return new Response('Select companies before exporting', { status: 400 });
  }
  const canUseRequestedScope = async (ids: string[]) => {
    const allowed = new Set(await filterAllowedCompanyIds(ids));
    return ids.every(id => allowed.has(id));
  };
  let targetCompanyIds: string[];
  if (requestedIds.length > 0) {
    targetCompanyIds = await filterAllowedCompanyIds(requestedIds);
    // Unlike a direct export, a preview confirms one exact company selection.
    // A missing or revoked membership must not silently reduce that selection.
    const allowed = new Set(targetCompanyIds);
    if (allowed.size === 0 || ((independent || previewFlow) && !requestedIds.every(id => allowed.has(id)))) {
      return new Response('Forbidden', { status: 403 });
    }
  } else {
    targetCompanyIds = [headerCompanyId];
  }

  const datesRequested = Boolean(getQueryStringParam(url, 'dateFrom') || getQueryStringParam(url, 'dateTo'));
  const fixedCalendar = await useFixedArchiveCalendar(previewFlow || datesRequested, independent, targetCompanyIds);
  // Legacy previews keep their existing calendar/preview gate.
  const needsExpandedPreview = previewFlow && (independent || !fixedCalendar || expectedSelection !== null);
  if (needsExpandedPreview && !independent) {
    const rollout = isArchiveFormRolloutEnabled() ? await getArchiveFormContext() : null;
    if (!rollout || rollout.companyId !== headerCompanyId || requestedIds.length === 0) {
      return new Response('Not found', { status: 404 });
    }
  }
  const previewChanged = () => new Response(
    'Дані в архіві оновилися. Відкрийте експорт ще раз, щоб перевірити новий підсумок.',
    { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } },
  );
  if (needsExpandedPreview && !previewOnly && !/^[a-f0-9]{64}$/.test(expectedSelection ?? '')) {
    return previewChanged();
  }

  const showEeDeclarations = !independent && await getShowEeDeclarationsForCompany(headerCompanyId);

  const filters = {
    ...readArchivePartyQueryParams(url.searchParams),
    dateFrom: getQueryStringParam(url, 'dateFrom') || undefined,
    dateTo: getQueryStringParam(url, 'dateTo') || undefined,
    customsOffice: getQueryStringParam(url, 'customsOffice') || undefined,
    currency: getQueryStringParam(url, 'currency') || undefined,
    consignor: getQueryStringParam(url, 'consignor') || undefined,
    consignee: getQueryStringParam(url, 'consignee') || undefined,
    contractHolder: getQueryStringParam(url, 'contractHolder') || undefined,
    hsCode: getQueryStringParam(url, 'hsCode') || undefined,
    declarationType: getQueryStringParam(url, 'declarationType') || undefined,
    searchTerm: getQueryStringParam(url, 'searchTerm') || undefined,
  };

  const columnsParam = getQueryStringParam(url, 'columns');
  const columnOrderParam = getQueryStringParam(url, 'columnOrder');

  const activeKeys = columnsParam
    ? columnsParam
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

  const columnOrder = columnOrderParam
    ? columnOrderParam
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

  const baseColumnMap: Record<string, string> = {
    mdNumber: 'Номер МД',
    registeredDate: 'Дата оформлення',
    status: 'Статус',
    type: 'Тип декларації',
    consignor: 'Відправник',
    consignee: 'Отримувач',
    invoiceValue: 'Фактурна вартість',
    invoiceCurrency: 'Валюта',
    goodsCount: 'Кількість товарів',
    customsOffice: 'Митниця',
    declarantName: 'Декларант',
    guid: 'GUID',
    mrn: 'Номер МРН',
    invoiceNumber: '№ Інвойсу',
    invoiceDate: 'Дата інвойсу',
    cmrNumber: '№ CMR/Накладної',
    cmrDate: 'Дата CMR/Накладної',
    contractNumber: '№ Контракту',
    contractDate: 'Дата контракту',
    manufacturer: 'Виробник',
    carrierName: 'Перевізник',
    deliveryTermsIncoterms: 'Умови поставки (Інкотермс)',
    deliveryTermsDetails: 'Місце поставки',
    goodsIndex: 'Номер товару в МД',
    goodsHSCode: 'Код УКТЗЕД товару',
    goodsDescription: 'Опис товару (графа 31)',
    goodsPrice: 'Фактурна вартість в валюті',
    goodsInvoiceValueUah: 'Фактурна вартість в грн',
    goodsInvoiceValueUsd: 'Фактурна вартість в дол',
    goodsCustomsValue: 'Митна вартість в грн',
    goodsPayments: 'Платежі по товару',
    transport: 'Транспорт',
    invoiceValueCurrency: 'Фактурна вартість (валюта)',
  };

  const defaultKeys = Object.keys(baseColumnMap);
  const keys = (columnOrder.length > 0 ? columnOrder : defaultKeys).filter((k) => (activeKeys.length > 0 ? activeKeys.includes(k) : true));

  const extraColumns = [
    { key: 'consigneeEdrpou', label: 'ЄДРПОУ контрактотримача' },
    { key: 'consigneeName', label: 'Назва контрактотримача' },
    { key: 'extraUnit', label: 'Дод. од. виміру' },
    { key: 'grossWeight', label: 'Вага брутто' },
    { key: 'netWeight', label: 'Вага нетто' },
    { key: 'usdRate', label: 'Курс дол' },
    { key: 'customsValueUsd', label: 'Митна вартість в дол' },
    { key: 'customsValueUsdPerKg', label: 'Митна вартість в дол за кг нетто' },
  ];

  const debugHeaders = debug
    ? [
        { key: 'usdRateDateRawUsed', label: 'debug_usdRateDateRaw' },
        { key: 'usdRateUsed', label: 'debug_usdRate' },
      ]
    : [];

  const where = buildWhere({ companyIds: targetCompanyIds, showEeDeclarations, filters, fixedCalendar });

  const fixtureExcluded = await readLocalAliasHiddenIds(session.user.email,targetCompanyIds);
  if (fixtureExcluded) where.id = { notIn: fixtureExcluded };

  const scope = { companyIds: targetCompanyIds, activeCompanyId: headerCompanyId, email: session.user.email, showEeDeclarations, localAliasExcluded:fixtureExcluded };
  const multi = independent || new Set(targetCompanyIds).size > 1 ? scope : null;
  // Check membership inside the actual read as well as before it, including
  // when the preview or confirmed download applies to one other company.
  const singleBatchWhere = { ...where, ...multiCompanyHydrationFilter(scope) };
  const selectionHash = needsExpandedPreview ? createHash('sha256').update(JSON.stringify([
    session.user.email, headerCompanyId, [...targetCompanyIds].sort(), showEeDeclarations, fixedCalendar,
    filters, activeKeys, columnOrder, debug, ...(fixtureExcluded ? [fixtureExcluded] : []),
  ])) : null;
  // Keep the same winning IDs for the two workbook passes. Query only IDs
  // up front and hydrate each batch with current company access constraints.
  const multiIds = multi ? await readMultiCompanyExportIds(multi, filters, fixedCalendar) : null;
  async function readBatch<Select extends Prisma.DeclarationSelect>(
    select: Select, cursor: string | null, offset: number, limit: number, snapshotIds = multiIds,
  ): Promise<Prisma.DeclarationGetPayload<{ select: Select }>[]> {
    if (!snapshotIds) {
      return db.declaration.findMany({
        where: singleBatchWhere, take: limit, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        orderBy: [{ date: 'desc' }, { id: 'desc' }], select,
      });
    }
    const ids = snapshotIds.slice(offset, offset + limit);
    if (!ids.length) return [];
    const rows = await db.declaration.findMany({
      where: { ...multiCompanyHydrationFilter(scope), id: { in: ids, ...(fixtureExcluded ? { notIn: fixtureExcluded } : {}) } },
      select: { ...select, id: true } as Select,
    });
    const byId = new Map(rows.map(row => [(row as { id: string }).id, row]));
    return ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
  }

  const paymentCodes = new Set<string>();

  const usdRateCache = new Map<string, number | null>();

  // The preview reuses the workbook's selection and detail check, without
  // generating a file or looking up any exchange rates.
  let found = 0;
  let ready = 0;
  const confirmedRows = needsExpandedPreview && expectedCounts !== null && !previewOnly
    ? new Map<string, boolean>() : null;

  // First pass: preview counts or collect payment codes for the workbook.
  let cursorId: string | null = null;
  let scanOffset = 0;
  const batchSize = 200;

  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    if (multiIds && scanOffset >= multiIds.length) break;
    const batch: DeclPaymentScanRow[] = await readBatch({ id: true, xmlData: true }, cursorId, scanOffset, batchSize);
    scanOffset += batchSize;
    if (!batch.length) {
      if (multiIds) continue;
      break;
    }

    for (const d of batch) {
      const mapped = readExportDetails(d.xmlData);
      if (previewOnly || expectedCounts !== null) {
        found += 1;
        if (mapped) ready += 1;
        selectionHash?.update(JSON.stringify([d.id, Boolean(mapped)]));
        confirmedRows?.set(d.id, Boolean(mapped));
      }
      if (previewOnly || !mapped) continue;
      try {
        const goodsList = Array.isArray((mapped as any)?.goods) ? (mapped as any).goods : [];
        for (const g of goodsList) {
          const payments = Array.isArray((g as any)?.payments) ? (g as any).payments : [];
          for (const p of payments) {
            const code = String((p as any)?.code || '').trim();
            const method = String((p as any)?.method ?? '').trim();
            if (!code || code === '---') continue;
            if (method !== '1' && method !== '2' && method !== '70' && method !== '71' && method !== '72' && method !== '99') continue;
            paymentCodes.add(code);
          }
        }
      } catch {
        continue;
      }
    }

    cursorId = batch[batch.length - 1].id;
  }

  if (!await canUseRequestedScope(targetCompanyIds)) {
    return new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  if (!independent && needsExpandedPreview && (await getActiveCompanyWithAccess()).companyId !== headerCompanyId) {
    return previewChanged();
  }
  if (JSON.stringify(await readLocalAliasHiddenIds(session.user.email,targetCompanyIds)) !== JSON.stringify(fixtureExcluded)) {
    return previewChanged();
  }
  const selection = selectionHash?.digest('hex');
  if (previewOnly) {
    return Response.json({ found, ready, skipped: found - ready, ...(selection ? { selection } : {}) }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }

  if (expectedCounts !== null && (ready === 0 || expectedCounts !== `${found},${ready}` ||
      (needsExpandedPreview && expectedSelection !== selection))) {
    return previewChanged();
  }

  const pass = new PassThrough();
  class ExportAccessRevoked extends Error {}
  const assertCurrentExportAccess = async () => {
    if (!await canUseRequestedScope(targetCompanyIds)) {
      throw new ExportAccessRevoked('Export access revoked');
    }
  };

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const filename = `Розширений_експорт_${yyyy}-${mm}-${dd}.xlsx`;

  const headers = [
    ...keys.map((k) => baseColumnMap[k] || k),
    ...extraColumns.map((c) => c.label),
    ...debugHeaders.map((c) => c.label),
    ...Array.from(paymentCodes).sort().map((code) => `Платіж ${code}`),
  ];

  (async () => {
    try {
      const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: pass, useStyles: false });
      const ws = workbook.addWorksheet('Export');

      ws.addRow(headers).commit();

      let writeCursorId: string | null = null;
      let writeOffset = 0;
      // The confirmed export never substitutes a freshly selected row, even
      // if the overall count is unchanged during this request.
      const workbookIds = confirmedRows ? [...confirmedRows.keys()] : multiIds;

      // eslint-disable-next-line no-constant-condition
      while (true) {
        if (req.signal.aborted || (workbookIds && writeOffset >= workbookIds.length)) break;
        const batch: DeclWriteRow[] = await readBatch(
          { id: true, customsId: true, mrn: true, status: true, xmlData: true }, writeCursorId, writeOffset, batchSize, workbookIds,
        );
        // A batch may have been read just before access was revoked.
        // Do not write it into the workbook until the exact scope is rechecked.
        await assertCurrentExportAccess();
        if (confirmedRows && workbookIds && batch.length !== Math.min(batchSize, workbookIds.length - writeOffset)) {
          throw new Error('Confirmed export selection changed');
        }
        writeOffset += batchSize;
        if (!batch.length) {
          if (workbookIds) continue;
          break;
        }

        for (const d of batch) {
          const mapped: any = readExportDetails(d.xmlData);
          if (confirmedRows && confirmedRows.get(d.id) !== Boolean(mapped)) {
            throw new Error('Confirmed export details changed');
          }
          if (!mapped) continue;

          const header = mapped.header || {};
          const rawData60 = parseRawData60FromXmlData(d.xmlData);
          const mdNumber = getMDNumber(rawData60, d.mrn);
          const statusText = getStatusText(rawData60, d.status);

          let completionDateRaw = '';
          const completionProtocol = Array.isArray(mapped.protocol)
            ? mapped.protocol.find((p: any) => p?.actionName && String(p.actionName).includes('Завершення митного оформлення'))
            : null;
          if (completionProtocol?.serverDate) {
            completionDateRaw = completionProtocol.serverDate;
          } else {
            completionDateRaw = header.currencyRateDateRaw || header.rawDate || rawData60?.ccd_registered || '';
          }
          const completionDate = completionDateRaw ? formatDateForExport(completionDateRaw) : '---';

          const usdRateDateRaw = getDeclarationRateDate(d.xmlData, header);

          const declarationType = rawData60
            ? [rawData60.ccd_01_01, rawData60.ccd_01_02, rawData60.ccd_01_03].filter(Boolean).join(' ') || rawData60.ccd_type || '---'
            : header.type || header.declarationType || '---';
          const mrn = d.mrn || header.mrn || '---';

          const carrier = Array.isArray(mapped.clients) ? mapped.clients.find((c: any) => c?.box === '50')?.name : undefined;
          const transport = Array.isArray(mapped.transports)
            ? mapped.transports
                .filter((t: any) => String(t?.box || '').trim() === '18')
                .map((t: any) => String(t?.name || '').trim())
                .filter((v: string) => v && v !== '---')
                .join('/') || '---'
            : '---';

          const paymentCodeList = Array.from(paymentCodes).sort();

          const goodsList = Array.isArray(mapped.goods) ? mapped.goods : [];

          let usdRate: number | null = null;
          if (usdRateDateRaw) {
            const cached = usdRateCache.get(usdRateDateRaw);
            if (cached !== undefined) {
              usdRate = cached;
            } else {
              const rate = await getUSDExchangeRateForDate(usdRateDateRaw, { fallbackToCurrent: false }).catch(() => null);
              await assertCurrentExportAccess();
              usdRate = typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : null;
              usdRateCache.set(usdRateDateRaw, usdRate);
            }
          }

          const addRow = (goods: any | null) => {
            const goodsIdx = goods?.index || (goods ? goodsList.indexOf(goods) + 1 : '');

            const effectiveGoodsIndex: number | null = (() => {
              if (!goods) return null;
              const goodsIndexNumber = typeof goodsIdx === 'number' ? goodsIdx : Number(goodsIdx);
              return Number.isFinite(goodsIndexNumber) && goodsIndexNumber > 0 ? goodsIndexNumber : null;
            })();

            const docInvoice = findDocumentInfo(mapped, effectiveGoodsIndex, [380]);
            const docCmr = findDocumentInfo(mapped, effectiveGoodsIndex, [730]);
            const docContract = findDocumentInfo(mapped, effectiveGoodsIndex, [4100, 4104]);

            const producerName = goods?.producerName || '---';

            const exchangeRate = Number(header.exchangeRate || 0);
            const invoiceValueInCurrency = Number(goods?.price || 0);
            const invoiceValueUah = invoiceValueInCurrency * exchangeRate;

            const netWeight = Number(goods?.netWeight || 0);
            const grossWeight = Number(goods?.grossWeight || 0);
            const customsValueUah = Number(goods?.customsValue || 0);

            const invoiceValueUsd = goods && usdRate !== null ? invoiceValueUah / usdRate : null;
            const customsValueUsd = customsValueUah > 0 && usdRate !== null ? customsValueUah / usdRate : null;
            const customsValueUsdPerKg = getCustomsValueUsdPerKg(customsValueUah, usdRate, netWeight);

            const base: any[] = [];
            for (const key of keys) {
              switch (key) {
                case 'mdNumber':
                  base.push(mdNumber);
                  break;
                case 'registeredDate':
                  base.push(completionDate);
                  break;
                case 'status':
                  base.push(statusText);
                  break;
                case 'type':
                  base.push(declarationType);
                  break;
                case 'transport':
                  base.push(transport);
                  break;
                case 'consignor':
                  base.push(header.consignor || '---');
                  break;
                case 'consignee':
                  base.push(header.consignee || '---');
                  break;
                case 'invoiceValue':
                  base.push(invoiceValueUah);
                  break;
                case 'invoiceCurrency':
                  base.push(header.invoiceCurrency || header.currency || '---');
                  break;
                case 'goodsCount':
                  base.push(goodsList.length || 0);
                  break;
                case 'customsOffice':
                  base.push(header.customsOffice || '---');
                  break;
                case 'declarantName':
                  base.push(header.declarantName || '---');
                  break;
                case 'guid':
                  base.push(rawData60?.guid || d.customsId || '---');
                  break;
                case 'mrn':
                  base.push(mrn);
                  break;
                case 'invoiceNumber':
                  base.push(docInvoice.number);
                  break;
                case 'invoiceDate':
                  base.push(docInvoice.date);
                  break;
                case 'cmrNumber':
                  base.push(docCmr.number);
                  break;
                case 'cmrDate':
                  base.push(docCmr.date);
                  break;
                case 'contractNumber':
                  base.push(docContract.number);
                  break;
                case 'contractDate':
                  base.push(docContract.date);
                  break;
                case 'manufacturer':
                  base.push(producerName);
                  break;
                default:
                  if (key === 'carrierName') base.push(carrier || '---');
                  else if (key === 'deliveryTermsIncoterms') base.push(header.deliveryTerms || '---');
                  else if (key === 'deliveryTermsDetails') base.push(`${header.deliveryPlace || ''} ${header.deliveryCountryCode || ''}`.trim() || '---');
                  else if (key === 'goodsIndex') base.push(goodsIdx);
                  else if (key === 'goodsHSCode') base.push(goods?.hsCode || '---');
                  else if (key === 'goodsDescription') base.push(goods?.description || '---');
                  else if (key === 'goodsPrice') base.push(invoiceValueInCurrency);
                  else if (key === 'goodsInvoiceValueUah') base.push(invoiceValueUah);
                  else if (key === 'goodsInvoiceValueUsd') base.push(invoiceValueUsd);
                  else if (key === 'goodsCustomsValue') base.push(customsValueUah);
                  else if (key === 'goodsPayments') base.push(formatGoodsPayments(goods));
                  else base.push('---');
                  break;
              }
            }

            const extra: any[] = [];
            const client9 = Array.isArray(mapped.clients) ? mapped.clients.find((c: any) => c?.box === '9') : null;
            extra.push(client9?.code || '---');
            extra.push(client9?.name || '---');
            extra.push(goods?.addUnitCode || '---');
            extra.push(grossWeight || 0);
            extra.push(netWeight || 0);
            extra.push(usdRate);
            extra.push(customsValueUsd);
            extra.push(customsValueUsdPerKg);

            const paymentMap = new Map<string, number>();
            const goodsPayments = Array.isArray(goods?.payments) ? goods.payments : [];
            for (const p of goodsPayments) {
              const code = String(p?.code || '').trim();
              const method = String(p?.method ?? '').trim();
              if (!code || code === '---') continue;

              if (method !== '1' && method !== '2' && method !== '70' && method !== '71' && method !== '72' && method !== '99') continue;

              const sumRaw = p?.sum;
              const num = typeof sumRaw === 'number' ? sumRaw : Number(sumRaw || 0);
              const sum = Number.isFinite(num) ? num : 0;
              const signed = method === '99' ? -Math.abs(sum) : sum;

              paymentMap.set(code, (paymentMap.get(code) || 0) + signed);
            }

            const debugCols: any[] = debug ? [usdRateDateRaw || '---', usdRate ?? '---'] : [];

            const payments: any[] = paymentCodeList.map((code) => (paymentMap.get(code) || 0).toFixed(2));

            ws.addRow([...base, ...extra, ...debugCols, ...payments]).commit();
          };

          if (goodsList.length === 0) {
            addRow(null);
          } else {
            for (const g of goodsList) {
              addRow(g);
            }
          }
        }

        writeCursorId = batch[batch.length - 1].id;
      }

      await assertCurrentExportAccess();
      await workbook.commit();
      pass.end();
    } catch (error) {
      if (error instanceof ExportAccessRevoked) {
        pass.destroy(new Error('Export access revoked'));
        return;
      }
      if (confirmedRows) {
        pass.destroy(new Error('Confirmed export could not be completed'));
        return;
      }
      try {
        pass.end();
      } catch {
        // ignore
      }
    }
  })();

  const webStream = Readable.toWeb(pass) as unknown as ReadableStream;

  return new Response(webStream, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-store',
    },
  });
}
