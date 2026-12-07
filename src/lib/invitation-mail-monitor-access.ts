import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';

export const INVITE_MAIL_ADMIN_EMAIL = 'andrii@brokerua.com';

export async function isInviteMailMonitorOperator() {
    const operator = process.env.MRNODE_INVITE_MONITOR_OPERATOR_ID?.trim();
    if (!operator) return false;
    const account = (await auth())?.user;
    if (!account?.id || account.id !== operator ||
        account.email?.toLowerCase() !== INVITE_MAIL_ADMIN_EMAIL) return false;
    const user = await db.user.findUnique({ where: { id: operator }, select: { email: true } });
    // The existing admin area is assigned by verified account identity, not the legacy User.role field.
    return user?.email.toLowerCase() === INVITE_MAIL_ADMIN_EMAIL;
}
