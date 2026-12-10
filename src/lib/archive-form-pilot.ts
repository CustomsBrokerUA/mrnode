import 'server-only';
import type { Prisma } from '@prisma/client';
import { getBackgroundSyncPilotCompanyWhere } from '@/lib/background-sync-config';

// A UI-only kill switch. Eligibility never outlives the existing one-company pilot.
export function getArchiveFormPilotCompanyWhere(now = new Date()): Prisma.CompanyWhereInput | null {
    const rawCode = process.env.MRNODE_BACKGROUND_SYNC_COMPANY_CODES?.trim();
    if (process.env.MRNODE_ARCHIVE_FORM_PILOT_DISABLED === '1' ||
        !process.env.MRNODE_BACKGROUND_SYNC_PILOT_UNTIL ||
        !/^(?:[0-9]{8}|[0-9]{10})$/.test(rawCode ?? '') ||
        !!process.env.MRNODE_BACKGROUND_SYNC_COMPANY_IDS?.trim()) return null;
    return getBackgroundSyncPilotCompanyWhere(now);
}


export function isArchiveFormRolloutEnabled() {
    return process.env.MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED === '1';
}

/** Dedicated archive rollout never widens the other experiments using the pilot scope. */
export function getArchiveFormCompanyWhere(now = new Date()): Prisma.CompanyWhereInput | null {
    if (isArchiveFormRolloutEnabled()) return { isActive: true, deletedAt: null };
    return getArchiveFormPilotCompanyWhere(now);
}
