import {
    BACKGROUND_SYNC_POLL_INTERVAL_MS, BACKGROUND_SYNC_WINDOW_DAYS,
    buildBackgroundSyncWindows,
    getBackgroundSyncHistoryFloor, getBackgroundSyncToday,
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
type Candidate = { kind: 'recent' | 'history' | 'recheck'; days: string[] };

const RECHECK_DAYS = 14;
const RECHECK_AGE_MS = 48 * 60 * 60_000;

/** Replay a bounded recent period, not the full archive, under the existing request budget. */
function planRechecks(now: Date, checkpoints: DayCheckpoint[]) {
    const today = getBackgroundSyncToday(now);
    const oldest = shiftBackgroundSyncDay(today, -RECHECK_DAYS);
    const floor = getBackgroundSyncHistoryFloor(now);
    const known = new Map(checkpoints.map((row) => [row.day, row]));
    // Provision the first week before allocating list slots to rechecks.
    for (let offset = 0; offset < BACKGROUND_SYNC_WINDOW_DAYS; offset++) {
        const day = shiftBackgroundSyncDay(today, -offset);
        if (day < floor) break;
        const row = known.get(day);
        if (!row?.verifiedAt || (offset > 0 && !row.closed)) return [];
    }
    return checkpoints.flatMap((row) => {
        if (!row.closed || !row.verifiedAt || row.day < floor || row.day < oldest || row.day >= today) return [];
        const dueAt = Math.max(row.verifiedAt.getTime() + RECHECK_AGE_MS, row.retryAt?.getTime() ?? 0);
        // Don't wake for a day that will have rolled out of the window by then.
        if (getBackgroundSyncToday(new Date(dueAt)) > shiftBackgroundSyncDay(row.day, RECHECK_DAYS)) return [];
        return [{ day: row.day, dueAt, retrying: row.retryAt !== null }];
    }).sort((a, b) => a.dueAt - b.dueAt || a.day.localeCompare(b.day));
}

export function getBackgroundSyncRecheckState(now: Date, checkpoints: DayCheckpoint[]) {
    const candidates = planRechecks(now, checkpoints);
    return {
        nextAt: candidates.length ? new Date(candidates[0].dueAt) : null,
        retryingDays: candidates.filter((row) => row.retrying).length,
    };
}

export function rememberBackgroundSyncListKind(kind: Candidate['kind'], previous: string | null): string {
    if (kind !== 'recent') return kind;
    if (previous === 'history' || previous === 'recent-after-history') return 'recent-after-history';
    if (previous === 'recheck' || previous === 'recent-after-recheck') return 'recent-after-recheck';
    return 'recent';
}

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
    // After a failed first-week check, the next eligible attempt should still
    // prefer those unchecked dates over ordinary historical backfill.
    const firstWeekStart = shiftBackgroundSyncDay(today, 1 - BACKGROUND_SYNC_WINDOW_DAYS);
    const verifiesFirstWeek = (candidate: Candidate | null) => candidate?.days.some(day => day >= firstWeekStart && missing(day));
    if (verifiesFirstWeek(recent)) return recent;
    if (verifiesFirstWeek(history)) return history;

    // Keep online freshness first and at least every other healthy list slot.
    if (recent && !lastListKind?.startsWith('recent')) return recent;

    const eligibleRechecks = planRechecks(now, checkpoints).filter((row) => row.dueAt <= now.getTime());
    const eligibleByDay = new Set(eligibleRechecks.map((row) => row.day));
    const recheckDays: string[] = [];
    const anchor = eligibleRechecks[0]?.day;
    if (anchor) {
        for (let offset = 0; offset < BACKGROUND_SYNC_WINDOW_DAYS; offset++) {
            const day = shiftBackgroundSyncDay(anchor, offset);
            if (!eligibleByDay.has(day)) break;
            recheckDays.unshift(day); // Worker expects the newest date first.
        }
    }
    const recheck: Candidate | null = recheckDays.length ? { kind: 'recheck', days: recheckDays } : null;
    if (history && recheck) {
        return lastListKind === 'history' || lastListKind === 'recent-after-history' ? recheck : history;
    }
    return history ?? recheck ?? recent;
}

export function countUnverifiedDays(now: Date, checkpoints: Pick<DayCheckpoint, 'day' | 'closed' | 'verifiedAt'>[]): number {
    const today = getBackgroundSyncToday(now);
    const windows = buildBackgroundSyncWindows({ mode: 'full', now });
    const floor = windows.at(-1)?.dateFrom ?? today;
    const total = (Date.parse(today) - Date.parse(floor)) / 86_400_000 + 1;
    return total - checkpoints.filter((row) => row.day >= floor && row.day <= today &&
        (row.closed || (row.day === today && row.verifiedAt))).length;
}
