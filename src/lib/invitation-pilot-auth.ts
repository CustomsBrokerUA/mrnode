import 'server-only';
import { db } from '@/lib/db';
import { usesInvitationEmailVerification } from './invitation-pilot';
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
