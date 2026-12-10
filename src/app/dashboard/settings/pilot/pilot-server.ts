import { auth } from '@/auth';
import { db } from '@/lib/db';
import { settingsNavigationPilotScope } from './pilot-access';

export async function pilotMembershipFilter() {
    const scope = settingsNavigationPilotScope(process.env);
    if (!scope) return null;
    if ((await auth())?.user?.id !== scope.userId) return null;
    return {
        userId: scope.userId, companyId: scope.companyId, role: 'OWNER', isActive: true,
        user: { activeCompanyId: scope.companyId },
        company: { deletedAt: null, isActive: true },
    };
}

export async function verifiedEditableCompanyId() {
    const where = await pilotMembershipFilter();
    if (!where) return null;
    const membership = await db.userCompany.findFirst({ where, select: { companyId: true } }).catch(() => null);
    return membership?.companyId ?? null;
}
