import { auth } from '@/auth';
import { getActiveCompanyWithAccess } from '@/lib/company-access';
import { db } from '@/lib/db';
import { getBackgroundSyncStatus, isBackgroundSyncEnabled, recordBackgroundSyncPresence } from '@/lib/background-sync-worker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const respond = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function handle(announcePresence: boolean) {
    if (!isBackgroundSyncEnabled()) return respond({ enabled: false });
    // The shared demo account must not trigger the real Customs transport.
    if (announcePresence && (await auth())?.user?.email === 'test@gmail.com') {
        return respond({ enabled: true, status: 'idle' });
    }
    const access = await getActiveCompanyWithAccess();
    if (!access.success || !access.companyId || !access.role) return respond({ enabled: true, status: 'idle' }, 401);
    const companyId = access.companyId;
    if (announcePresence && (access.role === 'OWNER' || access.role === 'MEMBER')) {
        const company = await db.company.findUnique({
            where: { id: companyId }, select: { customsToken: true, isActive: true, deletedAt: true },
        });
        if (!company?.isActive || company.deletedAt || !company.customsToken) return respond({ enabled: true, status: 'blocked' });
        await recordBackgroundSyncPresence(companyId, company.customsToken);
    }
    return respond(await getBackgroundSyncStatus(companyId));
}

export async function GET() {
    return handle(false);
}

export async function POST(request: Request) {
    const origin = request.headers.get('origin');
    if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== new URL(request.url).origin)) {
        return respond({ enabled: true, status: 'idle' }, 403);
    }
    return handle(true);
}
