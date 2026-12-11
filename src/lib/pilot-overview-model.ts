import { getBackgroundSyncToday, shiftBackgroundSyncDay } from './background-sync-policy';

export type OverviewPreset = '7d' | '30d' | 'year' | 'all';
export type OverviewRange = { from: string; to: string };
export type OverviewDay = {
    day: string; count: number; imports: number; exports: number;
    customs: number; invoice: number; customsKnown: number;
};
export type OverviewPoint = OverviewDay & OverviewRange & {
    checkedDays: number; totalDays: number; partial: boolean;
};
export type OverviewSnapshot = {
    today: string; firstDay: string | null;
    days: OverviewDay[]; verified: string[]; lastCheckedAt: string | null;
    completionNotice?: { missingDetail: number; storedDetail: number; uncertain: number };
    completionDates?: boolean; undatedCompleted?: number;
};
export const isOverviewPreset = (value: unknown): value is OverviewPreset =>
    value === '7d' || value === '30d' || value === 'year' || value === 'all';
export function parseOverviewDay(value: unknown): string | null {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const d = new Date(value + 'T00:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0,10) === value && value >= '1900-01-01' ? value : null;
}
export function isOverviewRange(value: unknown, today: string): value is OverviewRange {
    if (!value || typeof value !== 'object') return false;
    const r = value as Partial<OverviewRange>;
    const a = parseOverviewDay(r.from), b = parseOverviewDay(r.to);
    return !!a && !!b && a <= b && b <= today;
}
export function overviewRange(preset: OverviewPreset, today: string, firstDay: string | null): OverviewRange {
    if (preset === 'all') return { from: firstDay ?? today, to: today };
    if (preset === 'year') return { from: today.slice(0,4)+'-01-01', to: today };
    return { from: shiftBackgroundSyncDay(today, preset === '7d' ? -6 : -29), to: today };
}
export function currentOverviewDay(now = new Date()) { return getBackgroundSyncToday(now); }

const empty = (day: string): OverviewDay => ({ day, count: 0, imports: 0, exports: 0, customs: 0, invoice: 0, customsKnown: 0 });
const add = (a: OverviewDay,b: OverviewDay) => {
    a.count += b.count; a.imports += b.imports; a.exports += b.exports;
    a.customs += b.customs; a.invoice += b.invoice; a.customsKnown += b.customsKnown;
};
function nextMonth(day: string) {
    const d = new Date(day.slice(0,7) + '-01T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth()+1);
    return d.toISOString().slice(0,10);
}
export function buildOverview(snapshot: OverviewSnapshot, preset: OverviewPreset) {
    const range = overviewRange(preset, snapshot.today, snapshot.firstDay);
    const monthly = preset === 'year' || preset === 'all';
    const days = new Map(snapshot.days.map(d => [d.day, d]));
    const checked = new Set(snapshot.verified);
    const points: OverviewPoint[] = [];
    const totals = empty(range.from);
    let unknown = 0;
    for (let from = range.from; from <= range.to;) {
        const next = monthly ? nextMonth(from) : shiftBackgroundSyncDay(from, 1);
        const calendarEnd = shiftBackgroundSyncDay(next, -1);
        const to = calendarEnd < range.to ? calendarEnd : range.to;
        const p: OverviewPoint = { ...empty(from), from, to, checkedDays:0,totalDays:0,
            partial: monthly && (from.slice(8) !== '01' || to < calendarEnd) };
        for (let day = from; day <= to; day = shiftBackgroundSyncDay(day, 1)) {
            const d = days.get(day);
            if (d) add(p,d);
            p.totalDays++;
            if (checked.has(day)) p.checkedDays++;
        }
        if (p.checkedDays < p.totalDays) unknown++;
        add(totals,p); points.push(p);
        from = next;
    }
    return { range, points, totals, monthly, unknown };
}
