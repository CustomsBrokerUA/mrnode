import 'server-only';
import type { Prisma } from '@prisma/client';
import { isTokenBasedBackgroundSync } from './background-sync-mode';
import { DEMO_EMAIL } from './google-auth-policy';

// Exclude already scheduled demo-only work as well as new work.
const notDemoOnlyCompany: Prisma.CompanyWhereInput = { NOT: { userCompanies: {
    some: { isActive: true, user: { email: DEMO_EMAIL } },
    none: { isActive: true, user: { email: { not: DEMO_EMAIL } } },
} } };

function parseList(raw: string | undefined): string[] {
    return [...new Set((raw ?? '').split(',').map((value) => value.trim()).filter(Boolean))];
}

function isBeforePilotEnd(now: Date): boolean {
    const raw = process.env.MRNODE_BACKGROUND_SYNC_PILOT_UNTIL;
    if (raw === undefined) return true;
    const parts = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(raw);
    if (!parts || parts[0] !== raw) return false;
    const canonical = `${parts[1]}.${(parts[2] ?? '').padEnd(3, '0')}Z`;
    const end = new Date(canonical);
    return Number.isFinite(end.getTime()) && end.toISOString() === canonical && now < end;
}

/** Legacy allowlist retained for the independent archive preview. */
export function getBackgroundSyncPilotCompanyWhere(now = new Date()): Prisma.CompanyWhereInput | null {
    if (process.env.MRNODE_BACKGROUND_SYNC_ENABLED !== '1' || !isBeforePilotEnd(now)) return null;
    const ids = parseList(process.env.MRNODE_BACKGROUND_SYNC_COMPANY_IDS);
    const codes = parseList(process.env.MRNODE_BACKGROUND_SYNC_COMPANY_CODES).filter((code) => /^(?:[0-9]{8}|[0-9]{10})$/.test(code));
    const allowed: Prisma.CompanyWhereInput[] = [];
    if (ids.length) allowed.push({ id: { in: ids } });
    if (codes.length) allowed.push({ edrpou: { in: codes } });
    return allowed.length ? { isActive: true, deletedAt: null, OR: allowed } : null;
}

/** Management/status is available even if a company has no token. */
export function getBackgroundSyncStatusCompanyWhere(): Prisma.CompanyWhereInput | null {
    return isTokenBasedBackgroundSync()
        ? { isActive: true, deletedAt: null }
        : getBackgroundSyncCompanyWhere();
}

/** Global availability is explicit; the broad token mode is separately switched. */
export function getBackgroundSyncCompanyWhere(now = new Date()): Prisma.CompanyWhereInput | null {
    if (process.env.MRNODE_BACKGROUND_SYNC_ENABLED !== '1') return null;
    if (isTokenBasedBackgroundSync()) {
        return { ...notDemoOnlyCompany, isActive: true, deletedAt: null, customsToken: { not: null, notIn: [''] } };
    }
    if (process.env.MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN === '1') {
        return {
            ...notDemoOnlyCompany,
            isActive: true,
            deletedAt: null,
            customsToken: { not: null, notIn: [''] },
            syncSettings: { path: ['autoSyncEnabled'], equals: true },
        };
    }
    const pilot = getBackgroundSyncPilotCompanyWhere(now);
    return pilot ? { ...pilot, ...notDemoOnlyCompany } : null;
}
