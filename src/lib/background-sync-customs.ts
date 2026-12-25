import 'server-only';

import { appendNewDeclarationNotice, isNoticeEligibleDeclaration } from '@/lib/new-declaration-notices';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { BackgroundSyncOrigin } from '@/lib/background-sync-diagnostics';
import { CustomsService, type CustomsFailure } from '@/lib/customs-api';
import { decrypt } from '@/lib/crypto';
import { db } from '@/lib/db';
import { findDeletedDeclaration } from '@/lib/deleted-declarations';
import { resolveDeclarationIdentity } from '@/lib/declaration-identity';
import { writeSyncedDeclaration } from '@/lib/sync-declaration-guard';
import { updateDeclarationSummary } from '@/lib/declaration-summary';
import { mapXmlToDeclaration } from '@/lib/xml-mapper';
import { definitelyMissingDetail, MANUAL_DETAIL_ROLES, matchesManualDetailProof, type ManualDetailProof } from '@/lib/manual-background-detail';

type Failure = { ok: false; failure: CustomsFailure };
type ListResult = {
    ok: true;
    guids: string[];
    counts: { received: number; added: number; updated: number; skippedDeleted: number };
} | Failure;
type DetailResult = { ok: true; outcome: 'stored' | 'already-present' | 'not-found' } | Failure;
type CustomsListItem = Record<string, unknown>;
type Envelope = {
    data60_1?: unknown;
    data61_1?: string;
    backgroundSummaryPending?: true;
    backgroundArchiveDateFromSubmission?: true;
};

function fail(code: string, origin: BackgroundSyncOrigin): Failure {
    return { ok: false, failure: { code, origin } };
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
    const stamp = text(value)?.match(/^(\d{4})(\d\d)(\d\d)(?:T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d)?$/);
    return stamp ? dayDate(`${stamp[1]}-${stamp[2]}-${stamp[3]}`) : undefined;
}

// Only the exact scalar, declaration-level ccd_registered can replace the
// provisional archive date. Ignore nested metadata, version dates and aliases.
const registrationParser = new XMLParser({
    parseTagValue: false, removeNSPrefix: true, processEntities: false,
});

function promoteProvisionalArchiveDate(envelope: Envelope): Date | undefined {
    if (!envelope.backgroundArchiveDateFromSubmission || !envelope.data61_1) return;
    if (XMLValidator.validate(envelope.data61_1) !== true) return;
    const registeredDate = recordDate(registrationParser.parse(envelope.data61_1)?.ccd?.ccd_registered);
    if (registeredDate) delete envelope.backgroundArchiveDateFromSubmission;
    return registeredDate;
}

async function getService(companyId: string, manual?: ManualDetailProof): Promise<{ ok: true; service: CustomsService } | Failure> {
    const company = await db.company.findUnique({
        where: { id: companyId, ...(manual ? { userCompanies: { some: { userId: manual.requestedBy,
            isActive: true, role: { in: MANUAL_DETAIL_ROLES } } } } : {}) },
        select: { customsToken: true, edrpou: true, isActive: true, deletedAt: true, updatedAt: !!manual },
    });
    if (!company?.isActive || company.deletedAt ||
        (manual && !matchesManualDetailProof(company.customsToken, company.updatedAt, manual))) return fail('ACCESS_DENIED', 'company-access');
    if (!company.customsToken || !/^\d{1,12}$/.test(company.edrpou)) return fail('TOKEN_MISSING', 'credentials');
    try {
        const token = await decrypt(company.customsToken);
        if (!token.trim()) return fail('TOKEN_MISSING', 'credentials');
        return { ok: true, service: new CustomsService(token, company.edrpou, { background: true }) };
    } catch {
        return fail('AUTH', 'credentials');
    }
}

// Civil ranges contain no timezone-dependent instants on the wire.
export async function loadBackgroundSyncList(companyId: string, fromDay: string, toDay: string, noticeDays: readonly string[] = [], canContactCustoms?: () => Promise<boolean>): Promise<ListResult> {
    const dateFrom = dayDate(fromDay);
    const dateTo = dayDate(toDay);
    if (!dateFrom || !dateTo || fromDay > toDay || dateTo.getTime() - dateFrom.getTime() >= 45 * 86_400_000) {
        return fail('INVALID_REQUEST', 'validation');
    }
    try {
        const credentials = await getService(companyId);
        if (!credentials.ok) return credentials;
        if (canContactCustoms && !await canContactCustoms()) return fail('ONLINE_INACTIVE', 'company-access');
        const response = await credentials.service.getDeclarationsList(dateFrom, dateTo, { fromDay, toDay });
        if (!response.success) return { ok: false, failure: response.failure ?? { code: 'INVALID_RESPONSE', origin: 'response-format' } };
        if (!Array.isArray(response.data?.md)) return fail('INVALID_RESPONSE', 'response-format');

        const counts = { received: response.data.md.length, added: 0, updated: 0, skippedDeleted: 0 };
        let skippedIdentityConflicts = 0;
        const guidsByMrn = new Map<string, Set<string>>();
        const mrnsByGuid = new Map<string, Set<string>>();
        const seen = new Set<string>();
        const addIdentity = (map: Map<string, Set<string>>, key: string, value: string) => {
            const values = map.get(key) ?? new Set<string>();
            values.add(value);
            map.set(key, values);
        };
        const pending = new Set<string>();
        const items: Array<{
            source: CustomsListItem;
            guid: string;
            mrn?: string;
            submittedDate: Date;
            registeredDate?: Date;
        }> = [];
        for (const raw of response.data.md) {
            if (!raw || typeof raw !== 'object') return fail('INVALID_RESPONSE', 'response-format');
            const source = raw as CustomsListItem;
            const guid = text(source.guid);
            // 60.1 date_type=1 filters the submission day, not the optional
            // clearance/registration day shown separately in the archive.
            const submittedDate = recordDate(source.ccd_submitted);
            const registeredDate = recordDate(source.ccd_registered);
            if (!guid || !/^[\w.:/\-]{1,128}$/.test(guid) ||
                !submittedDate || submittedDate < dateFrom || submittedDate > dateTo ||
                (text(source.ccd_registered) && !registeredDate)) return fail('INVALID_RESPONSE', 'response-format');
            const mrn = text(source.MRN);
            if (mrn) {
                addIdentity(guidsByMrn, mrn.toUpperCase(), guid.toLowerCase());
                addIdentity(mrnsByGuid, guid.toLowerCase(), mrn.toUpperCase());
            }
            items.push({ source, guid, mrn, submittedDate, registeredDate });
        }

        for (const { source, guid, mrn, submittedDate, registeredDate } of items) {
            const key = guid.toLowerCase();
            if (seen.has(key)) continue;
            const paired = mrnsByGuid.get(key);
            if (!mrn && paired?.size === 1) continue; // Prefer the richer copy in the same response.
            seen.add(key);
            const pairedMrn = paired?.values().next().value;
            if ((paired?.size ?? 0) > 1 || (pairedMrn && (guidsByMrn.get(pairedMrn)?.size ?? 0) > 1)) {
                skippedIdentityConflicts++;
                continue;
            }
            const saved = await writeSyncedDeclaration(companyId, { customsId: guid, mrn }, async tx => {
                const resolution = await resolveDeclarationIdentity(tx, companyId, { customsId: guid, mrn });
                if (resolution.kind === 'conflict') return null;
                const match = resolution.kind === 'existing' ? resolution.match : null;
                const existing = match && await tx.declaration.findFirst({
                    where: { companyId, id: match.id },
                    select: { id: true, xmlData: true, summary: { select: { id: true } } },
                });
                if (match && !existing) return null;
                // Keep a persisted, same-identity GUID spelling when possible; exact queue
                // keys and old links may still refer to it. A padded legacy value is trimmed.
                const queueGuid = resolution.customsId ?? guid;
                const ccdStatus = text(source.ccd_status);
                const status = !ccdStatus ? undefined : ['R', '10', '11'].includes(ccdStatus) ? 'CLEARED'
                    : ['N', 'F', '90'].includes(ccdStatus) ? 'REJECTED' : 'PROCESSING';
                const metadata = {
                    date: registeredDate, status, customsId: queueGuid,
                    mrn: match?.mrn?.trim() ? undefined : mrn, declarantName: text(source.ccd_decl_name),
                    senderName: text(source.ccd_sender_name), recipientName: text(source.ccd_recipient_name),
                };
                if (existing) {
                    const envelope = parseEnvelope(existing.xmlData);
                    if (registeredDate) delete envelope.backgroundArchiveDateFromSubmission;
                    const previous = envelope.data60_1 as CustomsListItem | undefined;
                    const previousRegistration = previous?.ccd_registered;
                    // Keep an already observed registration on list refreshes that
                    // omit it. Never copy submission time into ccd_registered.
                    const data60_1 = !registeredDate && recordDate(previousRegistration)
                        ? { ...source, ccd_registered: previousRegistration }
                        : source;
                    await tx.declaration.update({
                        where: { id: existing.id },
                        data: {
                            ...metadata,
                            xmlData: JSON.stringify({ ...envelope, data60_1 }),
                        },
                    });
                    return {
                        added: false, queueGuid,
                        detailNeeded: !envelope.data61_1?.trim() || !existing.summary || !!envelope.backgroundSummaryPending,
                    };
                }
                await tx.declaration.create({
                    // Declaration.date is non-null. Until 60.1 gives us a
                    // registered day, a new record is indexed by submission day.
                    data: {
                        ...metadata, date: registeredDate ?? submittedDate,
                        status: status ?? 'PROCESSING', companyId,
                        xmlData: JSON.stringify({
                            data60_1: source,
                            ...(!registeredDate ? { backgroundArchiveDateFromSubmission: true } : {}),
                        }),
                    },
                });
                if (noticeDays.includes(submittedDate.toISOString().slice(0, 10)) &&
                    isNoticeEligibleDeclaration(status, mrn, text(source.ccd_type))) {
                    await appendNewDeclarationNotice(tx, companyId, new Date());
                }
                return { added: true, detailNeeded: true, queueGuid };
            });
            if (!saved.applied) {
                counts.skippedDeleted++;
                continue;
            }
            if (!saved.value) { skippedIdentityConflicts++; continue; }
            if (saved.value.added) counts.added++;
            else counts.updated++;
            if (saved.value.detailNeeded) pending.add(saved.value.queueGuid);
        }
        // Aggregate pilot diagnostics, including exclusions.
        // Never log company identifiers, declaration identifiers, tokens or response bodies.
        console.info('[background-sync] list persisted', JSON.stringify({
            fromDay, toDay, ...counts,
            ...(skippedIdentityConflicts ? { skippedIdentityConflicts } : {}),
            archived: counts.added + counts.updated, pendingDetails: pending.size,
        }));
        // A successful, empty list is positive evidence that the period has been checked.
        return { ok: true, guids: [...pending], counts };
    } catch {
        return fail('TRANSIENT', 'processing');
    }
}

async function projectStoredDetail(
    id: string,
    companyId: string,
    guid: string,
    mrn: string | null,
    xmlData: string,
    envelope: Envelope,
): Promise<boolean> {
    // The projection only references a live declaration via foreign keys;
    // deletion winning after this check cannot recreate the declaration.
    if (await findDeletedDeclaration(db, companyId, { customsId: guid, mrn })) return false;
    const before = await db.declarationSummary.findUnique({ where: { declarationId: id }, select: { updatedAt: true } });
    await updateDeclarationSummary(id, xmlData);
    const after = await db.declarationSummary.findUnique({ where: { declarationId: id }, select: { updatedAt: true } });
    if (!after || (before && after.updatedAt.getTime() <= before.updatedAt.getTime())) return false;
    if (envelope.backgroundSummaryPending) {
        const { backgroundSummaryPending: _pending, ...clean } = envelope;
        const marked = await writeSyncedDeclaration(companyId, { customsId: guid, mrn }, tx => tx.declaration.updateMany({
            where: { id, companyId, customsId: guid, xmlData },
            data: { xmlData: JSON.stringify(clean) },
        }));
        if (!marked.applied || !marked.value.count) return false;
    }
    return true;
}

export async function loadBackgroundSyncDetail(companyId: string, guid: string, manual?: ManualDetailProof, canContactCustoms?: () => Promise<boolean>): Promise<DetailResult> {
    if (!/^[\w.:/\-]{1,128}$/.test(guid)) return fail('INVALID_REQUEST', 'validation');
    try {
        const declaration = await db.declaration.findFirst({
            where: { companyId, customsId: guid },
            select: { id: true, mrn: true, date: true, xmlData: true, summary: { select: { id: true } } },
        });
        const ids = { customsId: guid, mrn: declaration?.mrn };
        if (!declaration || await findDeletedDeclaration(db, companyId, ids)) return { ok: true, outcome: 'not-found' };
        if (manual && !definitelyMissingDetail(declaration.xmlData)) return { ok: true, outcome: 'already-present' };
        const envelope = parseEnvelope(declaration.xmlData);
        if (typeof envelope.data61_1 === 'string' && envelope.data61_1.trim()) {
            const registeredDate = promoteProvisionalArchiveDate(envelope);
            let xmlData = declaration.xmlData;
            if (registeredDate) {
                xmlData = JSON.stringify(envelope);
                const saved = await writeSyncedDeclaration(companyId, ids, tx => tx.declaration.updateMany({
                    where: { id: declaration.id, companyId, customsId: guid, xmlData: declaration.xmlData, date: declaration.date },
                    data: { xmlData, date: registeredDate },
                }));
                if (!saved.applied) return { ok: true, outcome: 'not-found' };
                if (!saved.value.count) return fail('TRANSIENT', 'processing');
            }
            if ((!declaration.summary || envelope.backgroundSummaryPending) && xmlData &&
                !await projectStoredDetail(declaration.id, companyId, guid, declaration.mrn, xmlData, envelope)) {
                return fail('TRANSIENT', 'processing');
            }
            return { ok: true, outcome: 'already-present' };
        }

        const credentials = await getService(companyId, manual);
        // A revoked manual request may not block the whole company's scheduler.
        if (!credentials.ok && manual && credentials.failure.code === 'ACCESS_DENIED') return { ok:true, outcome:'not-found' };
        if (!credentials.ok) return credentials;
        if (canContactCustoms && !await canContactCustoms()) return fail('ONLINE_INACTIVE', 'company-access');
        const response = await credentials.service.getDeclarationDetails(guid);
        if (!response.success) return { ok: false, failure: response.failure ?? { code: 'INVALID_RESPONSE', origin: 'response-format' } };
        const xml = response.data?.xml;
        if (typeof xml !== 'string' || XMLValidator.validate(xml) !== true || !/<(?:[\w.-]+:)?ccd(?:\s|>)/i.test(xml) ||
            !mapXmlToDeclaration(xml)) {
            return fail('INVALID_RESPONSE', 'response-format');
        }
        if (manual) {
            const ccd = registrationParser.parse(xml)?.ccd;
            const observedMrn = text(ccd?.MRN ?? ccd?.mrn)?.toUpperCase();
            const observedGuid = text(ccd?.guid ?? ccd?.GUID)?.toLowerCase();
            if (text(ccd?.ccd_status) !== 'R' || !observedMrn || observedMrn !== declaration.mrn?.trim().toUpperCase() ||
                (observedGuid && observedGuid !== guid.trim().toLowerCase())) return fail('INVALID_RESPONSE', 'response-format');
        }
        const savedEnvelope: Envelope = { ...envelope, data61_1: xml, backgroundSummaryPending: true };
        const registeredDate = promoteProvisionalArchiveDate(savedEnvelope);
        const xmlData = JSON.stringify(savedEnvelope);
        // Never overwrite a concurrent manual refresh or recreate a deleted record.
        const saved = await writeSyncedDeclaration(companyId, ids, tx => tx.declaration.updateMany({
            where: {
                id: declaration.id, companyId, customsId: guid, xmlData: declaration.xmlData,
                ...(registeredDate ? { date: declaration.date } : {}),
            },
            data: { xmlData, ...(registeredDate ? { date: registeredDate } : {}) },
        }));
        if (!saved.applied) return { ok: true, outcome: 'not-found' };
        if (!saved.value.count) return fail('TRANSIENT', 'processing');
        if (!await projectStoredDetail(declaration.id, companyId, guid, declaration.mrn, xmlData, savedEnvelope)) {
            return fail('TRANSIENT', 'processing');
        }
        return { ok: true, outcome: 'stored' };
    } catch {
        return fail('TRANSIENT', 'processing');
    }
}
