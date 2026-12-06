import 'server-only';
import type { Prisma } from '@prisma/client';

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

/** Both browser requests and the durable worker must use this verified Company scope. */
export function getBackgroundSyncPilotCompanyWhere(now = new Date()): Prisma.CompanyWhereInput | null {
    if (process.env.MRNODE_BACKGROUND_SYNC_ENABLED !== '1' || !isBeforePilotEnd(now)) return null;
    const ids = parseList(process.env.MRNODE_BACKGROUND_SYNC_COMPANY_IDS);
    const codes = parseList(process.env.MRNODE_BACKGROUND_SYNC_COMPANY_CODES).filter((code) => /^(?:[0-9]{8}|[0-9]{10})$/.test(code));
    const allowed: Prisma.CompanyWhereInput[] = [];
    if (ids.length) allowed.push({ id: { in: ids } });
    if (codes.length) allowed.push({ edrpou: { in: codes } });
    return allowed.length ? { isActive: true, deletedAt: null, OR: allowed } : null;
}
