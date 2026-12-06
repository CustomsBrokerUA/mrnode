import 'server-only';

import { XMLValidator } from 'fast-xml-parser';
import { CustomsService, type CustomsFailure } from '@/lib/customs-api';
import { decrypt } from '@/lib/crypto';
import { db } from '@/lib/db';
import { updateDeclarationSummary } from '@/lib/declaration-summary';
import { mapXmlToDeclaration } from '@/lib/xml-mapper';

type Failure = { ok: false; failure: CustomsFailure };
type ListResult = { ok: true; guids: string[] } | Failure;
type DetailResult = { ok: true; outcome: 'stored' | 'already-present' | 'not-found' } | Failure;
type CustomsListItem = Record<string, unknown>;
type Envelope = { data60_1?: unknown; data61_1?: string; backgroundSummaryPending?: true };

function fail(code: string): Failure {
    return { ok: false, failure: { code } };
}

function text(value: unknown): string | undefined {
    const trimmed = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
    return trimmed || undefined;
}

function parseEnvelope(xmlData: string | null): Envelope {
    const raw = xmlData?.trim();
    if (!raw) return {};
    if (raw.startsWith('<')) return { data61_1: raw };
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
}

function dayDate(day: string): Date | undefined {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
    const parsed = new Date(day + 'T00:00:00.000Z');
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return;
    return parsed;
}

function recordDate(value: unknown): Date | undefined {
    const stamp = text(value)?.match(/^(\d{4})(\d\d)(\d\d)(?:T\d{6})?$/);
    return stamp ? dayDate(`${stamp[1]}-${stamp[2]}-${stamp[3]}`) : undefined;
}

async function getService(companyId: string): Promise<{ ok: true; service: CustomsService } | Failure> {
    const company = await db.company.findUnique({
        where: { id: companyId },
        select: { customsToken: true, edrpou: true, isActive: true, deletedAt: true },
    });
    if (!company?.isActive || company.deletedAt) return fail('ACCESS_DENIED');
    if (!company.customsToken || !/^\d{1,12}$/.test(company.edrpou)) return fail('TOKEN_MISSING');
    try {
        const token = await decrypt(company.customsToken);
        if (!token.trim()) return fail('TOKEN_MISSING');
        return { ok: true, service: new CustomsService(token, company.edrpou, { background: true }) };
    } catch {
        return fail('AUTH');
    }
}

// Civil ranges contain no timezone-dependent instants on the wire. The worker
// keeps one active job per company; serializable persistence also protects the
// background writer from a concurrent manual archive operation.
export async function loadBackgroundSyncList(companyId: string, fromDay: string, toDay: string): Promise<ListResult> {
    const dateFrom = dayDate(fromDay);
    const dateTo = dayDate(toDay);
    if (!dateFrom || !dateTo || fromDay > toDay || dateTo.getTime() - dateFrom.getTime() >= 45 * 86_400_000) {
        return fail('INVALID_REQUEST');
    }
    try {
        const credentials = await getService(companyId);
        if (!credentials.ok) return credentials;
        const response = await credentials.service.getDeclarationsList(dateFrom, dateTo, { fromDay, toDay });
        if (!response.success) return { ok: false, failure: response.failure ?? { code: 'INVALID_RESPONSE' } };
        if (!Array.isArray(response.data?.md)) return fail('INVALID_RESPONSE');

        const seen = new Set<string>();
        const pending = new Set<string>();
        const items: Array<{ source: CustomsListItem; guid: string; mrn?: string; date?: Date }> = [];
        for (const raw of response.data.md) {
            if (!raw || typeof raw !== 'object') return fail('INVALID_RESPONSE');
            const source = raw as CustomsListItem;
            const guid = text(source.guid);
            const date = recordDate(source.ccd_registered);
            if (!guid || !/^[\w.:/\-]{1,128}$/.test(guid) ||
                (text(source.ccd_registered) && !date) ||
                (date && (date < dateFrom || date > dateTo))) return fail('INVALID_RESPONSE');
            if (seen.has(guid)) continue;
            seen.add(guid);
            items.push({ source, guid, mrn: text(source.MRN), date });
        }

        for (const { source, guid, mrn, date } of items) {
            const detailNeeded = await db.$transaction(async tx => {
                const existing = await tx.declaration.findFirst({
                    where: { companyId, OR: [{ customsId: guid }, ...(mrn ? [{ mrn }] : [])] },
                    select: { id: true, date: true, xmlData: true, summary: { select: { id: true } } },
                });
                const storedDate = date ?? existing?.date;
                if (!storedDate || storedDate.toISOString().slice(0, 10) < fromDay || storedDate.toISOString().slice(0, 10) > toDay) {
                    return null;
                }
                const ccdStatus = text(source.ccd_status);
                const status = !ccdStatus ? undefined : ['R', '10', '11'].includes(ccdStatus) ? 'CLEARED'
                    : ['N', 'F', '90'].includes(ccdStatus) ? 'REJECTED' : 'PROCESSING';
                const metadata = {
                    date, status, customsId: guid,
                    mrn, declarantName: text(source.ccd_decl_name),
                    senderName: text(source.ccd_sender_name), recipientName: text(source.ccd_recipient_name),
                };
                if (existing) {
                    const envelope = parseEnvelope(existing.xmlData);
                    await tx.declaration.update({
                        where: { id: existing.id },
                        data: {
                            ...metadata,
                            xmlData: JSON.stringify({ ...envelope, data60_1: source }),
                        },
                    });
                    return !envelope.data61_1?.trim() || !existing.summary || !!envelope.backgroundSummaryPending;
                }
                await tx.declaration.create({
                    data: { ...metadata, date: storedDate, status: status ?? 'PROCESSING', companyId, xmlData: JSON.stringify({ data60_1: source }) },
                });
                return true;
            }, { isolationLevel: 'Serializable' });
            if (detailNeeded === null) return fail('INVALID_RESPONSE');
            if (detailNeeded) pending.add(guid);
        }
        // A successful, empty list is positive evidence that the period has been checked.
        return { ok: true, guids: [...pending] };
    } catch {
        return fail('TRANSIENT');
    }
}

async function projectStoredDetail(
    id: string,
    companyId: string,
    guid: string,
    xmlData: string,
    envelope: Envelope,
): Promise<boolean> {
    const before = await db.declarationSummary.findUnique({ where: { declarationId: id }, select: { updatedAt: true } });
    await updateDeclarationSummary(id, xmlData);
    const after = await db.declarationSummary.findUnique({ where: { declarationId: id }, select: { updatedAt: true } });
    if (!after || (before && after.updatedAt.getTime() <= before.updatedAt.getTime())) return false;
    if (envelope.backgroundSummaryPending) {
        const { backgroundSummaryPending: _pending, ...clean } = envelope;
        const marked = await db.declaration.updateMany({
            where: { id, companyId, customsId: guid, xmlData },
            data: { xmlData: JSON.stringify(clean) },
        });
        if (!marked.count) return false;
    }
    return true;
}

export async function loadBackgroundSyncDetail(companyId: string, guid: string): Promise<DetailResult> {
    if (!/^[\w.:/\-]{1,128}$/.test(guid)) return fail('INVALID_REQUEST');
    try {
        const declaration = await db.declaration.findFirst({
            where: { companyId, customsId: guid },
            select: { id: true, xmlData: true, summary: { select: { id: true } } },
        });
        if (!declaration) return { ok: true, outcome: 'not-found' };
        const envelope = parseEnvelope(declaration.xmlData);
        if (typeof envelope.data61_1 === 'string' && envelope.data61_1.trim()) {
            if ((!declaration.summary || envelope.backgroundSummaryPending) && declaration.xmlData &&
                !await projectStoredDetail(declaration.id, companyId, guid, declaration.xmlData, envelope)) {
                return fail('TRANSIENT');
            }
            return { ok: true, outcome: 'already-present' };
        }

        const credentials = await getService(companyId);
        if (!credentials.ok) return credentials;
        const response = await credentials.service.getDeclarationDetails(guid);
        if (!response.success) return { ok: false, failure: response.failure ?? { code: 'INVALID_RESPONSE' } };
        const xml = response.data?.xml;
        if (typeof xml !== 'string' || XMLValidator.validate(xml) !== true || !/<(?:[\w.-]+:)?ccd(?:\s|>)/i.test(xml) ||
            !mapXmlToDeclaration(xml)) {
            return fail('INVALID_RESPONSE');
        }
        const savedEnvelope: Envelope = { ...envelope, data61_1: xml, backgroundSummaryPending: true };
        const xmlData = JSON.stringify(savedEnvelope);
        // Never overwrite a concurrent manual refresh or recreate a deleted record.
        const saved = await db.declaration.updateMany({
            where: { id: declaration.id, companyId, customsId: guid, xmlData: declaration.xmlData },
            data: { xmlData },
        });
        if (!saved.count) return fail('TRANSIENT');
        if (!await projectStoredDetail(declaration.id, companyId, guid, xmlData, savedEnvelope)) {
            return fail('TRANSIENT');
        }
        return { ok: true, outcome: 'stored' };
    } catch {
        return fail('TRANSIENT');
    }
}
