import { getBackgroundSyncToday, shiftBackgroundSyncDay } from '@/lib/background-sync-policy';

export type RestoreFilter = { basis: 'deleted' | 'archive'; from?: string; to?: string };
export const RESTORABLE_MRN = /^[A-Z0-9]{18}$/;
const MRN_FIRST_DAY = '2022-10-02';

export function isCivilDay(s: unknown): s is string {
    if (typeof s !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(s)) return false;
    const parsed = new Date(s + 'T00:00:00.000Z');
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === s;
}

/** First instant of a calendar day in Kyiv; works across 23/25-hour days. */
export function kyivDayStart(day: string): Date {
    const center = Date.parse(day + 'T00:00:00.000Z');
    let lo = center - 36 * 60 * 60_000;
    let hi = center + 36 * 60 * 60_000;
    while (lo < hi) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (getBackgroundSyncToday(new Date(mid)) < day) lo = mid + 1;
        else hi = mid;
    }
    return new Date(lo);
}

export function restoreAgeFloor(now: Date): Date {
    const today = getBackgroundSyncToday(now);
    const target = String(Number(today.slice(0, 4)) - 3) + today.slice(4);
    // Calendar three years, clamping Feb 29 to the last day of February.
    const february28 = target.slice(0, 8) + '28';
    const cutoff = isCivilDay(target) ? target : february28;
    return kyivDayStart(cutoff > MRN_FIRST_DAY ? cutoff : MRN_FIRST_DAY);
}

export function parseRestoreFilter(input: unknown): RestoreFilter | null {
    if (!input || typeof input !== 'object') return null;
    const { basis, from, to } = input as Record<string, unknown>;
    if (basis !== 'deleted' && basis !== 'archive') return null;
    if (from !== undefined && !isCivilDay(from)) return null;
    if (to !== undefined && (!isCivilDay(to) || to === '9999-12-31')) return null;
    if (typeof from === 'string' && typeof to === 'string' && from > to) return null;
    return { basis, ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

export function getRestoreFilterDates(filter: RestoreFilter) {
    return { start: filter.from ? kyivDayStart(filter.from) : undefined,
        end: filter.to ? kyivDayStart(shiftBackgroundSyncDay(filter.to, 1)) : undefined };
}

export function canRestoreByMrn(row: { archiveDate: Date; mrn: string | null }, now: Date) {
    return !!row.mrn && RESTORABLE_MRN.test(row.mrn) && row.archiveDate >= restoreAgeFloor(now);
}
