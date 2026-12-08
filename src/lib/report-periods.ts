export type ReportPreset = '7d' | '30d' | 'month' | 'lastMonth' | 'year';

const KYIV_DAY = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Kyiv',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
});
const DAY_MS = 86_400_000;

export function isReportDayKey(value: string | undefined): value is string {
    return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** A date picker's calendar day uses a stable UTC-encoded range in the pilot.
 * Other inputs keep the legacy archive behaviour. */
export function getArchiveDayBound(value: string, edge: 'start' | 'end', fixedCalendar: boolean): Date {
    if (fixedCalendar && isReportDayKey(value)) {
        return new Date(value + (edge === 'start' ? 'T00:00:00.000Z' : 'T23:59:59.999Z'));
    }
    const date = new Date(value);
    if (edge === 'start') date.setHours(0, 0, 0, 0);
    else date.setHours(23, 59, 59, 999);
    return date;
}

export function isReportPreset(value: unknown): value is ReportPreset {
    return value === '7d' || value === '30d' || value === 'month' || value === 'lastMonth' || value === 'year';
}

function kyivCalendarDay(now: Date): Date {
    const parts = KYIV_DAY.formatToParts(now);
    const get = (kind: Intl.DateTimeFormatPartTypes) =>
        Number(parts.find(part => part.type === kind)?.value);
    return new Date(Date.UTC(get('year'), get('month') - 1, get('day')));
}

function dateKey(value: Date): string {
    return value.toISOString().slice(0, 10);
}

/** Use the Kyiv calendar's current date, encoded as the same YYYY-MM-DD
 * key the archive and Excel use. Today is included in the chosen count. */
export function getReportPresetDates(preset: ReportPreset, now = new Date()) {
    const today = kyivCalendarDay(now);
    const year = today.getUTCFullYear();
    const month = today.getUTCMonth();
    if (preset === 'month') {
        return { dateFrom: dateKey(new Date(Date.UTC(year, month, 1))), dateTo: dateKey(today) };
    }
    if (preset === 'lastMonth') {
        return { dateFrom: dateKey(new Date(Date.UTC(year, month - 1, 1))), dateTo: dateKey(new Date(Date.UTC(year, month, 0))) };
    }
    const count = preset === '7d' ? 7 : preset === '30d' ? 30 : 365;
    return { dateFrom: dateKey(new Date(today.getTime() - (count - 1) * DAY_MS)), dateTo: dateKey(today) };
}

type TrendRecord = {
    date: Date;
    summary?: { registeredDate?: Date | null; customsValue?: number | null } | null;
};

export function getReportTrends(rows: TrendRecord[], from?: string, to?: string, now = new Date()) {
    const today = kyivCalendarDay(now);
    const end = to ? new Date(to) : new Date(today.getTime() + DAY_MS - 1);
    if (!Number.isFinite(end.getTime())) return { points: [], cadence: "day" as const };
    const endDay = Date.parse(dateKey(end));
    const start = from ? new Date(from) : new Date(endDay - 29 * DAY_MS);
    if (!Number.isFinite(start.getTime())) return { points: [], cadence: "day" as const };
    const startDay = Date.parse(dateKey(start));
    const duration = (endDay - startDay) / DAY_MS + 1;
    if (duration < 1 || start > end) return { points: [], cadence: 'day' as const };
    const cadence = duration > 90 ? 'month' : 'day';
    const toMonth = (day: string) => day.slice(0, 7) + '-01';
    const points = new Map<string, { date: string; count: number; customsValue: number }>();
    const add = (date: string) => points.set(date, { date, count: 0, customsValue: 0 });
    if (cadence === 'month') {
        const cursor = new Date(toMonth(dateKey(start)));
        const last = toMonth(dateKey(end));
        while (dateKey(cursor) <= last) {
            add(dateKey(cursor));
            cursor.setUTCMonth(cursor.getUTCMonth() + 1);
        }
    } else {
        for (let day = startDay; day <= endDay; day += DAY_MS) add(dateKey(new Date(day)));
    }
    const inRange = (day: Date | null | undefined): day is Date =>
        day instanceof Date && day >= start && day <= end;
    for (const row of rows) {
        const registered = row.summary?.registeredDate;
        // Bounded report queries accept either timestamp; count each selected
        // declaration once, preferring registration when both dates qualify.
        const day = inRange(registered) ? registered
            : ((from || to || !registered) && inRange(row.date) ? row.date : null);
        if (!day) continue;
        const key = dateKey(day);
        const point = points.get(cadence === 'month' ? toMonth(key) : key);
        if (point) {
            point.count++;
            point.customsValue += row.summary?.customsValue ?? 0;
        }
    }
    return { points: [...points.values()], cadence };
}
