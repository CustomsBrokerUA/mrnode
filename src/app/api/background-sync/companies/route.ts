import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getBackgroundSyncCompanyWhere } from '@/lib/background-sync-config';
import { isOnlineOnlyBackgroundSync, isTokenBasedBackgroundSync } from '@/lib/background-sync-mode';
import { DEMO_EMAIL } from '@/lib/google-auth-policy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const respond = (enabled: boolean, companyIds: string[] = [], status = 200) =>
    Response.json({ enabled, companyIds }, { status, headers: { 'Cache-Control': 'no-store' } });

/** No credentials, declaration data, or presence writes. POST still must revalidate exact current company access. */
export async function GET() {
    try {
        const user = (await auth())?.user;
        if (!user?.id) return respond(false, [], 401);
        if (user.email?.toLowerCase() === DEMO_EMAIL.toLowerCase()
            || !isOnlineOnlyBackgroundSync() || !isTokenBasedBackgroundSync()) return respond(false);
        const company = getBackgroundSyncCompanyWhere();
        if (!company) return respond(false);
        const rows = await db.userCompany.findMany({
            where: { userId: user.id, isActive: true, role: { in: ['OWNER', 'MEMBER'] }, company },
            select: { companyId: true },
            orderBy: { companyId: 'asc' },
        });
        return respond(true, rows.map(row => row.companyId));
    } catch {
        return respond(false, [], 503);
    }
}
