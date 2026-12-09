const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const MAX_DATE_MS = 8_640_000_000_000_000;

export const BACKGROUND_SYNC_TIME_ZONE = 'Europe/Kyiv';
export const BACKGROUND_SYNC_POLL_INTERVAL_MS = 15 * MINUTE_MS;
export const BACKGROUND_SYNC_PRESENCE_TTL_MS = 30 * MINUTE_MS;
export const BACKGROUND_SYNC_WINDOW_DAYS = 7;
const RETRY_DELAYS_MS = [1, 5, 15].map((minutes) => minutes * MINUTE_MS);

/** Includes the first attempt. */
export const BACKGROUND_SYNC_MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

const RECENT_DAYS = { week: 7, month: 30, quarter: 90, year: 365 } as const;
export type BackgroundSyncMode = keyof typeof RECENT_DAYS | 'full';
export type BackgroundSyncWindow = { dateFrom: string; dateTo: string };

function civilDayToEpoch(day: string): number {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new RangeError('Expected YYYY-MM-DD');
    const value = Date.parse(`${day}T00:00:00.000Z`);
    if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== day) {
        throw new RangeError('Invalid calendar day');
    }
    return value;
}

/** ISO label for the civil day of this instant, not its UTC date. */
export function getBackgroundSyncToday(now: Date, timeZone = BACKGROUND_SYNC_TIME_ZONE): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        calendar: 'iso8601',
        numberingSystem: 'latn',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(now);
    const year = parts.find(({ type }) => type === 'year')!.value.padStart(4, '0');
    const month = parts.find(({ type }) => type === 'month')!.value;
    const day = parts.find((part) => part.type === 'day')!.value;
    return `${year}-${month}-${day}`;
}

/** Shift a civil-date label without host timezone or DST arithmetic. */
export function shiftBackgroundSyncDay(day: string, delta: number): string {
    if (!Number.isInteger(delta)) throw new RangeError('Expected whole calendar days');
    return new Date(civilDayToEpoch(day) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function getBackgroundSyncHistoryFloor(now: Date, timeZone = BACKGROUND_SYNC_TIME_ZONE): string {
    const year = Number(getBackgroundSyncToday(now, timeZone).slice(0, 4)) - 3;
    return `${String(year).padStart(4, '0')}-01-01`;
}

/** Inclusive date-only windows, newest first, with no gaps or overlap. */
export function buildBackgroundSyncWindows({
    mode,
    now,
    timeZone = BACKGROUND_SYNC_TIME_ZONE,
}: {
    mode: BackgroundSyncMode;
    now: Date;
    timeZone?: string;
}): BackgroundSyncWindow[] {
    const today = getBackgroundSyncToday(now, timeZone);
    const floor = getBackgroundSyncHistoryFloor(now, timeZone);
    const recentFrom = mode === 'full' ? floor : shiftBackgroundSyncDay(today, 1 - RECENT_DAYS[mode]);
    const start = recentFrom < floor ? floor : recentFrom;
    const windows: BackgroundSyncWindow[] = [];
    const stageStarts = Object.values(RECENT_DAYS)
        .map((days) => shiftBackgroundSyncDay(today, 1 - days))
        .filter((day) => day > start);
    stageStarts.push(start);

    // Longer plans reuse the exact windows for each completed shorter stage.
    let dateTo = today;
    for (const stageStart of stageStarts) {
        while (dateTo >= stageStart) {
            const candidateFrom = shiftBackgroundSyncDay(dateTo, 1 - BACKGROUND_SYNC_WINDOW_DAYS);
            const dateFrom = candidateFrom < stageStart ? stageStart : candidateFrom;
            windows.push({ dateFrom, dateTo });
            dateTo = shiftBackgroundSyncDay(dateFrom, -1);
        }
    }
    return windows;
}

export function getBackgroundSyncPresenceExpiresAt(lastSeenAt: Date): Date {
    return new Date(lastSeenAt.getTime() + BACKGROUND_SYNC_PRESENCE_TTL_MS);
}

/** Call with the last authenticated presence timestamp, never an unverified ping. */
export function isBackgroundSyncOnline(lastSeenAt: Date | null | undefined, now: Date): boolean {
    return !!lastSeenAt && lastSeenAt.getTime() <= now.getTime()
        && now.getTime() < getBackgroundSyncPresenceExpiresAt(lastSeenAt).getTime();
}

type RetryInput = {
    status?: number | null;
    code?: string | null;
    /** HTTP Retry-After: delta seconds, HTTP-date string or an absolute Date. */
    retryAfter?: string | number | Date | null;
};

const AUTH_CODES = new Set([
    'UNAUTHORIZED', 'FORBIDDEN', 'ACCESS_DENIED', 'AUTH_REQUIRED', 'AUTH_DENIED',
    'AUTHENTICATION_FAILED', 'AUTHORIZATION_FAILED', 'INVALID_TOKEN', 'TOKEN_EXPIRED',
]);
const RATE_CODES = new Set(['RATE_LIMIT', 'RATE_LIMITED', 'TOO_MANY_REQUESTS']);
const TRANSIENT_CODES = new Set([
    'ECONNABORTED', 'ECONNREFUSED', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'ETIMEDOUT',
    'ERR_NETWORK', 'NETWORK_ERROR', 'TIMEOUT', 'TRANSIENT',
]);
const TRANSIENT_HTTP = new Set([408, 500, 502, 503, 504]);

function retryAfterEpoch(value: RetryInput['retryAfter'], nowMs: number): number {
    if (value instanceof Date) return value.getTime();
    const text = typeof value === 'string' ? value.trim() : '';
    if ((typeof value === 'number' && Number.isFinite(value) && value >= 0) || /^\d+$/.test(text)) {
        return Math.min(MAX_DATE_MS, nowMs + Number(value) * 1000);
    }
    // Do not let Date.parse interpret a malformed delta as a calendar year.
    if (/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(text)) return Date.parse(text);
    return Number.NaN;
}

export type BackgroundSyncRetryDecision =
    | { retry: true; retryAt: Date; reason: 'rate-limit' | 'transient' }
    | { retry: false; reason: 'auth-denied' | 'permanent' | 'retry-exhausted' };

/** Attempt is one-based. Persist the decision's absolute timestamp across worker restarts. */
export function getBackgroundSyncRetryDecision({
    failure,
    attempt,
    now,
}: {
    failure: RetryInput;
    attempt: number;
    now: Date;
}): BackgroundSyncRetryDecision {
    const code = failure.code?.trim().toUpperCase().replace(/[ -]+/g, '_') ?? '';
    const status = failure.status;
    if (status === 401 || status === 403 || AUTH_CODES.has(code)) {
        return { retry: false, reason: 'auth-denied' };
    }
    const rateLimit = status === 429 || RATE_CODES.has(code);
    const transient = status != null ? TRANSIENT_HTTP.has(status) : TRANSIENT_CODES.has(code);
    if (!rateLimit && !transient) return { retry: false, reason: 'permanent' };

    const delay = RETRY_DELAYS_MS[attempt - 1];
    if (delay === undefined) return { retry: false, reason: 'retry-exhausted' };
    const nowMs = now.getTime();
    const retryAfter = retryAfterEpoch(failure.retryAfter, nowMs);
    const earliest = Math.max(nowMs + delay, Number.isFinite(retryAfter) ? retryAfter : nowMs);
    return { retry: true, retryAt: new Date(Math.min(MAX_DATE_MS, earliest)), reason: rateLimit ? 'rate-limit' : 'transient' };
}
