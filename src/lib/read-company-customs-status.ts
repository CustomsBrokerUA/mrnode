import 'server-only';

import { createHash } from 'node:crypto';
import { db } from '@/lib/db';
import { projectCompanyCustomsStatus, type CompanyCustomsStatus } from './company-customs-status';

export async function readCompanyCustomsStatuses(
    userId: string,
    companyIds: string[],
): Promise<Map<string, CompanyCustomsStatus>> {
    if (!companyIds.length) return new Map();
    const companies = await db.company.findMany({
        where: {
            id: { in: companyIds },
            deletedAt: null,
            userCompanies: { some: { userId, isActive: true } },
        },
        select: {
            id: true, isActive: true, customsToken: true, updatedAt: true,
            backgroundSync: { select: { credentialVersion: true, blockedReason: true, lastAttemptResult: true, lastAttemptOrigin: true, lastAttemptHttpStatus: true } },
            backgroundSyncActivities: {
                orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }], take: 1, select: { checkedAt: true },
            },
        },
    });
    return new Map(companies.map(company => {
        const token = company.customsToken;
        const background = company.backgroundSync;
        // An old access refusal must not be attached to a replaced credential.
        const sameCredential = Boolean(token && background
            && createHash('sha256').update(token).digest('hex') === background.credentialVersion);
        const blocked = sameCredential && background?.blockedReason === 'CUSTOMS_ACCESS';
        const lastSuccess = company.backgroundSyncActivities[0]?.checkedAt;
        const denied = blocked && background?.lastAttemptOrigin === 'http'
            && (background.lastAttemptHttpStatus === 401 || background.lastAttemptHttpStatus === 403);
        const initiatorUnlisted = sameCredential && background?.lastAttemptResult === 'initiator-not-registered'
            && background.lastAttemptOrigin === 'http' && background.lastAttemptHttpStatus === 400;
        const confirmed = sameCredential && background?.lastAttemptResult === 'ok'
            && lastSuccess && company.updatedAt && lastSuccess >= company.updatedAt;
        return [company.id, projectCompanyCustomsStatus({
            isActive: company.isActive,
            hasToken: Boolean(token),
            backgroundAccessBlocked: blocked,
            backgroundCheckAt: lastSuccess,
            evidence: denied ? 'denied' : initiatorUnlisted ? 'initiator-not-registered' : confirmed ? 'confirmed' : undefined,
        })];
    }));
}
