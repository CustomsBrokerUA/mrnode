import 'server-only';
import { db } from '@/lib/db';
import { invitationAuthMode, usesInvitationEmailVerification } from './invitation-pilot';
import { readInviteToken } from './invitation-token';

export async function readPilotAuthInvite(value: unknown) {
    const token = readInviteToken(value);
    const now = new Date();
    if (!token) return undefined;
    const invite = await db.companyInvitation.findFirst({
        where: {
            token, requiresEmailConfirmation: true, status: 'PENDING', expiresAt: { gt: now },
            company: { isActive: true, deletedAt: null },
        },
        select: { companyId: true, email: true },
    });
    return invite && usesInvitationEmailVerification(invite.companyId, invite.email, process.env, now) ? token : undefined;
}

export async function readCompanyAuthInvite(value: unknown) {
    const token = readInviteToken(value);
    if (!token) return undefined;
    const now = new Date();
    const invitation = await db.companyInvitation.findFirst({
        where: { token, status: 'PENDING', expiresAt: { gt: now }, role: { in: ['MEMBER', 'VIEWER'] },
            company: { isActive: true, deletedAt: null } },
        select: { companyId: true, email: true, requiresEmailConfirmation: true, targetUserId: true },
    });
    return invitation && invitationAuthMode(invitation, process.env, now) !== 'reissue' ? token : undefined;
}
