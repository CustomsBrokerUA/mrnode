import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';

export async function isInviteMailMonitorOperator() {
    const operator = process.env.MRNODE_INVITE_MONITOR_OPERATOR_ID?.trim();
    if (!operator) return false;
    const account = (await auth())?.user;
    if (!account?.id || account.id !== operator) return false;
    const user = await db.user.findUnique({ where: { id: operator }, select: { role: true } });
    return user?.role === 'ADMIN';
}
