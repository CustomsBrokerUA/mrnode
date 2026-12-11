import 'server-only';

import { createHash } from 'node:crypto';
import { db } from '@/lib/db';

export const manualDetailEnabled = () => process.env.MRNODE_MANUAL_DETAIL_REQUEST_ENABLED === '1';
export const MANUAL_DETAIL_ROLES = ['OWNER', 'MEMBER'];
export const MANUAL_DETAIL_WINDOW_MS = 15 * 60_000;
const PROOF_WINDOW_MS = 30 * 86_400_000;

export function definitelyMissingDetail(raw: string | null) {
    if (raw && Buffer.byteLength(raw) > 65_536) return false;
    if (!raw?.trim()) return true;
    try {
        const object: unknown = JSON.parse(raw);
        if (!object || Array.isArray(object) || typeof object !== 'object' || !('data60_1' in object) ||
            !object.data60_1 || Array.isArray(object.data60_1) || typeof object.data60_1 !== 'object') return false;
        if (!('data61_1' in object) || object.data61_1 === null) return true;
        return typeof object.data61_1 === 'string' && !object.data61_1.trim();
    } catch { return false; }
}

type CredentialEvidence = {
    customsToken: string | null; updatedAt: Date;
    backgroundSync: { credentialVersion: string; blockedReason: string | null } | null;
    backgroundSyncActivities: Array<{ checkedAt: Date }>;
};
export function hasManualDetailCredentialProof(company: CredentialEvidence, now: Date) {
    const token = company.customsToken;
    return !!token?.trim() && !!company.backgroundSync && !company.backgroundSync.blockedReason &&
        company.backgroundSync.credentialVersion === createHash('sha256').update(token).digest('hex') &&
        company.backgroundSyncActivities.some(({checkedAt}) => checkedAt >= company.updatedAt && checkedAt <= now &&
            checkedAt.getTime() >= now.getTime() - PROOF_WINDOW_MS);
}

export const manualCredentialSelect = {
    customsToken: true, updatedAt: true,
    backgroundSync: { select: { credentialVersion: true, blockedReason: true, lastManualDetailRequestAt: true } },
    backgroundSyncActivities: { take: 1, orderBy: { checkedAt: 'desc' as const }, select: { checkedAt: true } },
} as const;

/** Called by the worker just before transport for manual-only entries. */
export type ManualDetailProof = { requestedBy: string; credentialVersion: string; companyUpdatedAt: Date };

export function matchesManualDetailProof(token: string | null, updatedAt: Date | undefined, proof: ManualDetailProof) {
    return !!token && updatedAt?.getTime() === proof.companyUpdatedAt.getTime() &&
        createHash('sha256').update(token).digest('hex') === proof.credentialVersion;
}

export async function readManualDetailProof(companyId: string, requestedBy: string, requestedAt: Date | null, now: Date): Promise<ManualDetailProof | null> {
    if (!manualDetailEnabled() || !requestedAt || requestedAt > now || now.getTime()-requestedAt.getTime()>86_400_000) return null;
    const member = await db.userCompany.findFirst({
        where: { companyId, userId: requestedBy, isActive: true, role: { in: MANUAL_DETAIL_ROLES },
            user: { email: { not: 'test@gmail.com' } }, company: { isActive: true, deletedAt: null } },
        select: { company: { select: manualCredentialSelect } },
    });
    if (!member?.company.backgroundSync || member.company.updatedAt > requestedAt ||
        !hasManualDetailCredentialProof(member.company, now)) return null;
    return { requestedBy, credentialVersion: member.company.backgroundSync.credentialVersion, companyUpdatedAt: member.company.updatedAt };
}
