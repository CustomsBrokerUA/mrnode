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
            id: true, isActive: true, customsToken: true,
            backgroundSync: { select: { credentialVersion: true, blockedReason: true } },
            backgroundSyncActivities: {
                orderBy: { checkedAt: 'desc' }, take: 1, select: { checkedAt: true },
            },
            syncHistory: {
                where: { type: '60.1', status: 'success', errorsCount: 0 },
                orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true },
            },
        },
    });
    return new Map(companies.map(company => {
        const token = company.customsToken;
        const background = company.backgroundSync;
        // An old access refusal must not be attached to a replaced credential.
        const blocked = Boolean(token && background?.blockedReason === 'CUSTOMS_ACCESS'
            && createHash('sha256').update(token).digest('hex') === background.credentialVersion);
        return [company.id, projectCompanyCustomsStatus({
            isActive: company.isActive,
            hasToken: Boolean(token),
            backgroundAccessBlocked: blocked,
            backgroundCheckAt: company.backgroundSyncActivities[0]?.checkedAt,
            manualSyncAt: company.syncHistory[0]?.createdAt,
        })];
    }));
}
