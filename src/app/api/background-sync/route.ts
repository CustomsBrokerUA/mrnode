import { auth } from '@/auth';
import { checkCompanyAccess, getActiveCompanyWithAccess } from '@/lib/company-access';
import { db } from '@/lib/db';
import { getBackgroundSyncStatusCompanyWhere } from '@/lib/background-sync-config';
import { isOnlineOnlyBackgroundSync, isTokenBasedBackgroundSync } from '@/lib/background-sync-mode';
import { getBackgroundSyncStatus, recordBackgroundSyncPresence, runBackgroundSyncTick } from '@/lib/background-sync-worker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MRNODE_PUBLIC_ORIGIN = 'https://mrnode.brokerua.com';

const respond = (data: unknown, status = 200) =>
    Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function handle(announcePresence: boolean, selectedCompanyId?: string, signal?: AbortSignal) {
    const scope = getBackgroundSyncStatusCompanyWhere();
    if (!scope && !selectedCompanyId) return respond({ enabled: false });
    const access = selectedCompanyId
        ? await checkCompanyAccess(selectedCompanyId)
        : await getActiveCompanyWithAccess();
    if (!access.success || !access.companyId || !access.role || (selectedCompanyId && access.companyId !== selectedCompanyId)) {
        return respond({ enabled: true, status: 'idle' }, selectedCompanyId ? 403 : 401);
    }
    const companyId = access.companyId;
    if (!scope) {
        const company = await db.company.findFirst({
            where: { id: companyId, isActive: true, deletedAt: null }, select: { id: true },
        });
        return company ? respond({ enabled: false }) : respond({ enabled: true, status: 'idle' }, 403);
    }
    // The shared demo account must not trigger the real Customs transport.
    const isDemo = announcePresence && (await auth())?.user?.email === 'test@gmail.com';
    const canAnnounce = announcePresence && !isDemo && (access.role === 'OWNER' || access.role === 'MEMBER');
    const company = await db.company.findFirst({
        where: { id: companyId, ...scope },
        select: { id: true, customsToken: canAnnounce },
    });
    if (!company) return isTokenBasedBackgroundSync()
        ? respond({ enabled: true, status: 'blocked' })
        : respond({ enabled: false });
    if (isDemo) return respond({ enabled: true, status: 'idle' });
    if (canAnnounce) {
        if (!company.customsToken) return respond({ enabled: true, status: 'blocked' });
        if (selectedCompanyId) {
            const latest = await checkCompanyAccess(companyId);
            if (!latest.success || latest.companyId !== companyId || (latest.role !== 'OWNER' && latest.role !== 'MEMBER')) {
                return respond({ enabled: true, status: 'idle' }, 403);
            }
        }
        if (isOnlineOnlyBackgroundSync()) {
            // Each new provider operation requires a current first-party request.
            // Access can be revoked between the initial lookup and the transport.
            const stillAuthorized = async () => {
                if (signal?.aborted || !selectedCompanyId || !isOnlineOnlyBackgroundSync()) return false;
                const session = await auth();
                if (!session?.user || session.user.email === 'test@gmail.com') return false;
                const latest = await checkCompanyAccess(companyId);
                return !signal?.aborted && latest.success && latest.companyId === companyId
                    && (latest.role === 'OWNER' || latest.role === 'MEMBER');
            };
            if (!await stillAuthorized()) return respond({ enabled: true, status: 'idle' }, 403);
            await recordBackgroundSyncPresence(companyId, company.customsToken);
            await runBackgroundSyncTick({ companyId, stillAuthorized });
        } else {
            await recordBackgroundSyncPresence(companyId, company.customsToken);
        }
    }
    if (!announcePresence || (isTokenBasedBackgroundSync() && !canAnnounce)) {
        const [status, tokenCount] = await Promise.all([
            getBackgroundSyncStatus(companyId),
            // On GET only check for a credential, never select its encrypted value.
            db.company.count({ where: { ...scope, id: companyId, AND: [
                { customsToken: { not: null } },
                { customsToken: { not: '' } },
            ] } }),
        ]);
        // A selected company never falls back to the account-wide active one.
        if (selectedCompanyId && !(await checkCompanyAccess(selectedCompanyId)).success) {
            return respond({ enabled: true, status: 'idle' }, 403);
        }
        if (!tokenCount && isTokenBasedBackgroundSync()) return respond({ enabled: true, status: 'blocked' });
        const snapshot = status.enabled && !tokenCount ? { ...status, status: 'blocked' } : status;
        return respond(isOnlineOnlyBackgroundSync() && announcePresence
            ? { ...snapshot, onlineDriver: false } : snapshot);
    }
    const status = await getBackgroundSyncStatus(companyId);
    if (selectedCompanyId && !(await checkCompanyAccess(companyId)).success) {
        return respond({ enabled: true, status: 'idle' }, 403);
    }
    return respond(status);
}

function readCompany(request?: Request) {
    const values = request ? new URL(request.url).searchParams.getAll('companyId') : [];
    if (values.length > 1 || (values.length === 1 && !/^[a-zA-Z0-9_-]{1,128}$/.test(values[0]))) {
        return null;
    }
    return values[0] as string | undefined;
}

export async function GET(request?: Request) {
    const companyId = readCompany(request);
    return companyId === null ? respond({ enabled: true, status: 'idle' }, 400) : handle(false, companyId);
}

function getRenderExternalOrigin(): string | null {
    const raw = process.env.RENDER_EXTERNAL_URL;
    if (!raw || !/^https?:\/\//i.test(raw)) return null;
    try {
        const url = new URL(raw);
        if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
        return url.origin;
    } catch {
        return null;
    }
}

export async function POST(request: Request) {
    const origin = request.headers.get('origin');
    // Render can pass an internal request URL and use its default service hostname
    // for RENDER_EXTERNAL_URL. Trust MRNode's exact public origin, never forwarded headers.
    if (request.headers.get('sec-fetch-site') === 'cross-site' ||
        (origin && origin !== new URL(request.url).origin &&
            origin !== getRenderExternalOrigin() && origin !== MRNODE_PUBLIC_ORIGIN)) {
        return respond({ enabled: true, status: 'idle' }, 403);
    }
    const companyId = readCompany(request);
    if (companyId === null) return respond({ enabled: true, status: 'idle' }, 400);
    // No fallback to a header company in request-driven mode; GET stays read-only.
    if (isOnlineOnlyBackgroundSync() && (!companyId || !origin)) {
        return respond({ enabled: true, status: 'idle' }, 400);
    }
    return handle(true, companyId, request.signal);
}
