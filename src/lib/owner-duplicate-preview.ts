import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { inspectStoredCompletion } from '@/lib/customs-completion';
import { inspectInTransaction } from '../../scripts/dry-run-declaration-aliases.cjs';

const maxWindow = 48 * 60 * 60 * 1000;
function pilotConfig(env: NodeJS.ProcessEnv, now: number) {
    const owner = env.MRNODE_DUPLICATE_PREVIEW_OWNER_ID ?? '';
    const company = env.MRNODE_DUPLICATE_PREVIEW_COMPANY_CODE ?? '';
    const raw = env.MRNODE_DUPLICATE_PREVIEW_UNTIL ?? '';
    if (!/^[\w-]{1,128}$/.test(owner) || !/^(?:\d{8}|\d{10})$/.test(company) ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(raw)) return null;
    const until = Date.parse(raw);
    if (!Number.isFinite(until) || new Date(until).toISOString() !== raw.replace(/Z$/, '.000Z') ||
        until <= now || until - now > maxWindow) return null;
    return { owner, company, until };
}

const hiddenStatus = { kind: 'hidden' } as const;
const unavailableStatus = { kind: 'unavailable' } as const;
const sampleIsCurrent = (until: number) => Date.now() < until;

export async function getOwnerDuplicatePreview() {
    const cfg = pilotConfig(process.env, Date.now());
    if (!cfg) return hiddenStatus;
    const session = await auth();
    if (session?.user?.id !== cfg.owner || !sampleIsCurrent(cfg.until)) return hiddenStatus;
    const authorizedWhere = {
        edrpou: cfg.company, isActive: true, deletedAt: null,
        userCompanies: { some: { userId: cfg.owner, role: 'OWNER' as const, isActive: true } },
    };
    try {
        const summary = await db.$transaction(async tx => {
            await tx.$executeRaw`SET TRANSACTION READ ONLY`;
            await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
            await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
            const company = await tx.company.findFirst({ where: authorizedWhere, select: { id: true, name: true } });
            if (!company) return hiddenStatus;
            const report = await inspectInTransaction(tx, inspectStoredCompletion, { companyId: company.id, from: undefined, to: undefined, max: 80 }, undefined);
            if (report.incomplete || !report.counts || !report.metrics) return unavailableStatus;
            const { candidates, eligible } = report.counts;
            const model = report.metrics.archiveDateOrRegistration;
            return {
                kind: 'ready' as const, company: company.name, until: cfg.until,
                candidates, eligible, excluded: candidates - eligible,
                archiveBefore: model.beforeRows, archiveAfter: model.afterRows,
                customsSame: model.beforeCustoms === model.afterCustoms,
                invoiceSame: model.beforeInvoice === model.afterInvoice,
            };
        }, { isolationLevel: 'RepeatableRead', timeout: 9_000 });
        if (summary.kind === 'hidden' || !sampleIsCurrent(cfg.until)) return hiddenStatus;
        // Check current access again before sending a result from the read snapshot.
        const stillOwner = await db.company.findFirst({ where: authorizedWhere, select: { id: true } });
        return stillOwner && sampleIsCurrent(cfg.until) ? summary : hiddenStatus;
    } catch {
        // Do not expose raw DB/client errors, record identifiers, or XML.
        return hiddenStatus;
    }
}
