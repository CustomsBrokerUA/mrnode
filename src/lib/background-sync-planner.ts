import {
    BACKGROUND_SYNC_POLL_INTERVAL_MS,
    buildBackgroundSyncWindows,
    getBackgroundSyncToday,
    isBackgroundSyncOnline,
    shiftBackgroundSyncDay,
} from './background-sync-policy';

type DayCheckpoint = { day: string; closed: boolean; verifiedAt: Date | null; retryAt: Date | null };
type Context = {
    now: Date;
    lastSeenAt: Date;
    lastRecentAt: Date | null;
    lastListKind: string | null;
    checkpoints: DayCheckpoint[];
};
type Candidate = { kind: 'recent' | 'history'; days: string[] };

// RetryAt is recorded even for failed windows that have never contained a declaration.
export function selectBackgroundSyncList({ now, lastSeenAt, lastRecentAt, lastListKind, checkpoints }: Context): Candidate | null {
    const today = getBackgroundSyncToday(now);
    const rows = new Map(checkpoints.map((row) => [row.day, row]));
    const yesterday = shiftBackgroundSyncDay(today, -1);
    const freshDue = isBackgroundSyncOnline(lastSeenAt, now) &&
        (!lastRecentAt || getBackgroundSyncToday(lastRecentAt) !== today ||
            now.getTime() - lastRecentAt.getTime() >= BACKGROUND_SYNC_POLL_INTERVAL_MS);
    const isDue = (day: string) => {
        const row = rows.get(day);
        return !row?.retryAt || row.retryAt <= now;
    };
    const missing = (day: string) => {
        const row = rows.get(day);
        return !row?.closed && (!row?.verifiedAt || day !== today);
    };

    let recent: Candidate | null = null;
    let history: Candidate | null = null;
    for (const window of buildBackgroundSyncWindows({ mode: 'full', now })) {
        const eligible: string[] = [];
        for (let day = window.dateTo; day >= window.dateFrom; day = shiftBackgroundSyncDay(day, -1)) {
            // Small overlap catches late arrivals without regularly re-reading the full history.
            const freshOverlap = freshDue && (day === today || (day === yesterday && eligible[0] === today));
            if (!isDue(day) || (!missing(day) && !freshOverlap)) {
                if (eligible.length) break;
                continue;
            }
            eligible.push(day);
        }
        if (eligible[0] === today) {
            recent = { kind: 'recent', days: eligible };
        } else if (eligible.length) {
            history = { kind: 'history', days: eligible };
            break;
        }
    }
    // Reserve the first request for new data, but let history progress while users stay online.
    return recent && history ? (lastListKind === 'recent' ? history : recent) : recent ?? history;
}

export function countUnverifiedDays(now: Date, checkpoints: Pick<DayCheckpoint, 'day' | 'closed' | 'verifiedAt'>[]): number {
    const today = getBackgroundSyncToday(now);
    const windows = buildBackgroundSyncWindows({ mode: 'full', now });
    const floor = windows.at(-1)?.dateFrom ?? today;
    const total = (Date.parse(today) - Date.parse(floor)) / 86_400_000 + 1;
    return total - checkpoints.filter((row) => row.day >= floor && row.day <= today &&
        (row.closed || (row.day === today && row.verifiedAt))).length;
}
