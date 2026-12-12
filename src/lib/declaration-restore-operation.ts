import 'server-only';

import { randomUUID } from 'node:crypto';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { resolveDeclarationIdentity } from '@/lib/declaration-identity';
import { db } from '@/lib/db';
import { aliasMutationBlocked, conflictsWithLocalAliasRestore, localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';
import { CustomsService, type CustomsFailure } from '@/lib/customs-api';
import { decrypt } from '@/lib/crypto';
import { lockDeclarationChanges, normalizeCustomsRefs } from '@/lib/deleted-declarations';
import { canRestoreByMrn, isCivilDay } from '@/lib/declaration-restore-policy';
import { updateDeclarationSummary } from '@/lib/declaration-summary';
import { mapXmlToDeclaration } from '@/lib/xml-mapper';

type Job = { id: string; companyId: string; deletionId: string; requestedBy: string; leaseId: string };
export type RestoreOutcome = { outcome: 'restored' } | { outcome: 'failed'; message: string } |
    { outcome: 'retry' | 'defer'; message: string; retryAt: Date };
const GATE = 'customs';
const parser = new XMLParser({ parseTagValue: false, removeNSPrefix: true, processEntities: false });
const text = (value: unknown) => typeof value === 'string' ? value.trim() || null : null;
const roles = ['OWNER', 'MEMBER'];
const failed = (message: string): RestoreOutcome => ({ outcome: 'failed', message });
const retry = (message: string, ms: number): RestoreOutcome => ({ outcome: 'retry', message, retryAt: new Date(Date.now() + ms) });
const defer = (message: string, ms: number): RestoreOutcome => ({ outcome: 'defer', message, retryAt: new Date(Date.now() + ms) });

function parseDetail(xml: unknown, mrn: string, customsId: string | null) {
    if (typeof xml !== 'string' || XMLValidator.validate(xml) !== true) return null;
    const ccd = parser.parse(xml)?.ccd;
    if (!ccd || Array.isArray(ccd) || typeof ccd !== 'object') return null;
    const observed = normalizeCustomsRefs({ mrn: text(ccd.MRN ?? ccd.mrn), customsId: text(ccd.guid ?? ccd.GUID) });
    const expected = normalizeCustomsRefs({ mrn, customsId });
    if (observed.mrn !== expected.mrn || (observed.customsId && expected.customsId && observed.customsId !== expected.customsId)) return null;
    if (!mapXmlToDeclaration(xml)) return null;
    const civil = text(ccd.ccd_registered)?.match(/^(\d{4})(\d{2})(\d{2})(?:T(?:[01]\d|2[0-3])[0-5]\d[0-5]\d)?$/);
    const day = civil ? civil.slice(1).join('-') : null;
    const parsedStatus = text(ccd.ccd_status)?.toUpperCase();
    const status = !parsedStatus ? null : ['N', 'F', '90'].includes(parsedStatus) ? 'REJECTED'
        : ['R', '10', '11'].includes(parsedStatus) ? 'CLEARED' : 'PROCESSING';
    return { guid: expected.customsId ?? observed.customsId, xmlData: JSON.stringify({ data61_1: xml }), status,
        date: isCivilDay(day) ? new Date(day + 'T00:00:00Z') : null };
}

function backoffMs(failure?: CustomsFailure) {
    const raw = failure?.retryAfter;
    const number = typeof raw === 'number' ? raw : /^\d+$/.test(raw ?? '') ? Number(raw) : Number.NaN;
    const ms = Number.isFinite(number) ? number * 1000 : typeof raw === 'string' ? Date.parse(raw) - Date.now() : 0;
    return Math.max(60_000, Number.isFinite(ms) ? ms : 0);
}

export async function executeQueuedDeclarationRestore(job: Job): Promise<RestoreOutcome> {
    let transportLease: string | null = null;
    let releaseAfter = 1_000;
    try {
        const now = new Date();
        const lease = { id: job.id, companyId: job.companyId, deletionId: job.deletionId, requestedBy: job.requestedBy,
            status: 'running', leaseId: job.leaseId, leaseUntil: { gt: now } };
        const [claimed, membership, marker] = await Promise.all([
            db.declarationRestoreJob.findFirst({ where: lease, select: { id: true } }),
            db.userCompany.findFirst({
                where: { companyId: job.companyId, userId: job.requestedBy, isActive: true, role: { in: roles },
                    company: { isActive: true, deletedAt: null }, user: { email: { not: 'test@gmail.com' } } },
                select: { company: { select: { customsToken: true, edrpou: true, syncSettings: true } } },
            }),
            db.deletedDeclaration.findFirst({ where: { id: job.deletionId, companyId: job.companyId } }),
        ]);
        if (!claimed) return defer('Очікуємо наступної перевірки черги.', 5_000);
        const company = membership?.company;
        if (!company?.customsToken || !/^\d{8,10}$/.test(company.edrpou)) return failed('Немає доступу або чинного токена компанії.');
        if (!marker?.mrn || !canRestoreByMrn(marker, now)) return failed('Декларація більше не відповідає умовам відновлення.');
        if (localAliasMutationGuardEnabled() && await db.$transaction(async tx => {
            await lockDeclarationChanges(tx, job.companyId);
            return conflictsWithLocalAliasRestore(tx, job.companyId, marker);
        }, { isolationLevel: 'ReadCommitted' })) return failed(aliasMutationBlocked);
        const token = (await decrypt(company.customsToken)).trim();
        if (!token) return failed('Перевірте токен компанії.');

        const manual = await db.syncJob.findFirst({ where: {
            companyId: job.companyId, status: 'processing', updatedAt: { gte: new Date(now.getTime() - 10 * 60_000) },
        }, select: { id: true } });
        if (manual) return defer('Очікуємо завершення активної синхронізації.', 60_000);
        const delayRaw = company.syncSettings && typeof company.syncSettings === 'object' && !Array.isArray(company.syncSettings)
            ? Number(company.syncSettings.requestDelay) : 1;
        const delay = (Number.isFinite(delayRaw) ? Math.max(1, Math.min(10, Math.floor(delayRaw))) : 1) * 1000;

        await db.backgroundSyncGate.createMany({ data: [{ id: GATE }], skipDuplicates: true });
        const gateNow = new Date();
        const leaseId = randomUUID();
        const held = await db.backgroundSyncGate.updateMany({
            where: { id: GATE, AND: [
                { OR: [{ leaseUntil: null }, { leaseUntil: { lte: gateNow } }] },
                { OR: [{ nextRequestAt: null }, { nextRequestAt: { lte: gateNow } }] },
            ] },
            data: { leaseId, leaseUntil: new Date(gateNow.getTime() + 40_000), activeCompanyId: job.companyId },
        });
        if (!held.count) {
            const current = await db.backgroundSyncGate.findUnique({ where: { id: GATE }, select: { nextRequestAt: true } });
            return defer('Очікуємо доступного запиту до митниці.', Math.max(5_000,
                (current?.nextRequestAt?.getTime() ?? 0) - Date.now()));
        }
        transportLease = leaseId;
        releaseAfter = delay;
        const response = await new CustomsService(token, company.edrpou, { background: true, detailTimeoutMs: 12_000 })
            .getDeclarationDetails(marker.mrn, 'MRN');
        if (!response.success) {
            const failure = response.failure;
            if (failure?.code === 'RATE_LIMIT' || failure?.status === 429) {
                releaseAfter = backoffMs(failure);
                return retry('Митниця обмежила запити. Повторимо пізніше.', releaseAfter);
            }
            if (failure?.status === 401 || failure?.status === 403) {
                releaseAfter = 60_000;
                return failed('Митниця не підтвердила доступ. Перевірте токен компанії.');
            }
            if (failure?.code === 'TRANSIENT' || (failure?.status ?? 0) >= 500) return retry('Митниця тимчасово не відповідає. Повторимо пізніше.', 60_000);
            return failed('Митниця не повернула дані цієї декларації.');
        }
        const detail = parseDetail(response.data?.xml, marker.mrn, marker.customsId);
        if (!detail) return failed('Митниця повернула неповні або невідповідні дані.');

        const saved = await db.$transaction(async tx => {
            await lockDeclarationChanges(tx, job.companyId);
            const leaseNow = { ...lease, leaseUntil: { gt: new Date() } };
            if (!await tx.declarationRestoreJob.count({ where: leaseNow })) return null;
            if (!await tx.userCompany.count({ where: { companyId: job.companyId, userId: job.requestedBy,
                isActive: true, role: { in: roles }, user: { email: { not: 'test@gmail.com' } },
                company: { isActive: true, deletedAt: null, customsToken: company.customsToken } } })) return null;
            const current = await tx.deletedDeclaration.findFirst({ where: { id: marker.id, companyId: job.companyId } });
            if (!current || current.mrn !== marker.mrn || current.deletedAt.getTime() !== marker.deletedAt.getTime() ||
                !canRestoreByMrn(current, new Date())) return null;
            if (await tx.deletedDeclaration.count({ where: { companyId: job.companyId, id: { not: marker.id }, OR: [
                { mrn: marker.mrn }, ...(detail.guid ? [{ customsId: detail.guid }] : []),
            ] } })) return null;
            if (await conflictsWithLocalAliasRestore(tx, job.companyId, current) ||
                (detail.guid !== current.customsId && await conflictsWithLocalAliasRestore(tx, job.companyId, { mrn: current.mrn, customsId: detail.guid }))) return null;
            const identity = await resolveDeclarationIdentity(tx, job.companyId, { customsId: detail.guid, mrn: marker.mrn });
            if (identity.kind === 'conflict') return null;
            const present = identity.kind === 'existing' && await tx.declaration.findFirst({
                where: { id: identity.match.id, companyId: job.companyId }, select: { id: true, xmlData: true },
            });
            if (identity.kind === 'existing' && !present) return null;
            const data = { companyId: job.companyId, customsId: identity.customsId, mrn: identity.mrn, xmlData: detail.xmlData,
                status: detail.status ?? current.archiveStatus, date: detail.date ?? current.archiveDate };
            const stored = !present ? await tx.declaration.create({ data, select: { id: true } })
                : !present.xmlData ? await tx.declaration.update({ data, where: { id: present.id }, select: { id: true } }) : present;

            await tx.deletedDeclaration.delete({ where: { id: marker.id, companyId: job.companyId } });
            // Archive write, marker removal and durable receipt commit together.
            const complete = await tx.declarationRestoreJob.updateMany({
                where: { ...leaseNow, leaseUntil: { gt: new Date() } },
                data: { status: 'restored', finishedAt: new Date(), leaseId: null, leaseUntil: null, lastError: null },
            });
            if (!complete.count) throw new Error('restore lease changed; roll back');
            return { id: stored.id, project: !present || !present.xmlData };
        }, { isolationLevel: 'ReadCommitted' });
        if (!saved) return failed('Запис або доступ змінилися. Оновіть список.');
        if (saved.project) await updateDeclarationSummary(saved.id, detail.xmlData).catch(() => {});
        await import('@/lib/statistics-cache').then(x => x.invalidateCompanyStatisticsCache(job.companyId)).catch(() => {});
        return { outcome: 'restored' };
    } catch {
        return retry('Не вдалося завершити спробу. Повторимо пізніше.', 60_000);
    } finally {
        if (transportLease) await db.backgroundSyncGate.updateMany({
            where: { id: GATE, leaseId: transportLease },
            data: { leaseId: null, leaseUntil: null, activeCompanyId: null, nextRequestAt: new Date(Date.now() + releaseAfter) },
        }).catch(() => {});
    }
}
