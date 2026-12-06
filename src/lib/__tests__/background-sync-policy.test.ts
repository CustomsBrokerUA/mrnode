import { describe, expect, it } from 'vitest';
import {
    BACKGROUND_SYNC_MAX_ATTEMPTS,
    BACKGROUND_SYNC_POLL_INTERVAL_MS,
    BACKGROUND_SYNC_PRESENCE_TTL_MS,
    buildBackgroundSyncWindows,
    getBackgroundSyncHistoryFloor,
    getBackgroundSyncPresenceExpiresAt,
    getBackgroundSyncRetryDecision,
    getBackgroundSyncToday,
    isBackgroundSyncOnline,
    shiftBackgroundSyncDay,
    type BackgroundSyncMode,
} from '../background-sync-policy';

describe('background sync Kyiv date policy', () => {
    it('moves the history floor at Kyiv New Year even while UTC is in December', () => {
        const before = new Date('2025-12-31T21:59:59.999Z');
        const after = new Date('2025-12-31T22:00:00.000Z');
        expect(getBackgroundSyncToday(before)).toBe('2025-12-31');
        expect(getBackgroundSyncToday(after)).toBe('2026-01-01');
        expect(getBackgroundSyncHistoryFloor(before)).toBe('2022-01-01');
        expect(getBackgroundSyncHistoryFloor(after)).toBe('2023-01-01');
        expect(getBackgroundSyncToday(after, 'UTC')).toBe('2025-12-31');
    });

    it('preserves leap days and crosses Kyiv daylight-saving changes without drift', () => {
        expect(shiftBackgroundSyncDay('2024-03-01', -1)).toBe('2024-02-29');
        expect(shiftBackgroundSyncDay('2025-03-01', -1)).toBe('2025-02-28');
        expect(shiftBackgroundSyncDay('2026-03-29', 1)).toBe('2026-03-30');
        expect(getBackgroundSyncToday(new Date('2026-03-29T21:00:00Z'))).toBe('2026-03-30');
        expect(() => shiftBackgroundSyncDay('2025-02-29', 0)).toThrow(RangeError);
    });

    const now = new Date('2025-12-31T22:01:00Z');
    const modes: BackgroundSyncMode[] = ['week', 'month', 'quarter', 'year', 'full'];
    const lengths = [7, 30, 90, 365, 1097];

    it.each(modes)('covers %s from the newest date exactly once, in chunks of at most seven days', (mode) => {
        const windows = buildBackgroundSyncWindows({ mode, now });
        expect(windows[0]).toEqual({ dateFrom: '2025-12-26', dateTo: '2026-01-01' });
        let expectedTo = '2026-01-01';
        const covered = new Set<string>();
        for (const { dateFrom, dateTo } of windows) {
            expect(dateTo).toBe(expectedTo);
            expect(dateFrom >= '2023-01-01').toBe(true);
            const days: string[] = [];
            for (let day = dateFrom; day <= dateTo; day = shiftBackgroundSyncDay(day, 1)) {
                expect(covered.has(day)).toBe(false);
                days.push(day);
                covered.add(day);
            }
            expect(days.length).toBeGreaterThan(0);
            expect(days.length).toBeLessThanOrEqual(7);
            expectedTo = shiftBackgroundSyncDay(dateFrom, -1);
        }
        expect(covered.size).toBe(lengths[modes.indexOf(mode)]);
        if (mode === 'full') expect(windows.at(-1)?.dateFrom).toBe('2023-01-01');
    });

    it('keeps shorter stages intact when extending a job, including after restart', () => {
        const full = buildBackgroundSyncWindows({ mode: 'full', now });
        const restoredNow = new Date(now.toISOString());
        for (const mode of modes.slice(0, -1)) {
            const stage = buildBackgroundSyncWindows({ mode, now: restoredNow });
            expect(full.slice(0, stage.length)).toEqual(stage);
        }
        expect(buildBackgroundSyncWindows({ mode: 'full', now: restoredNow })).toEqual(full);
    });
});

describe('background sync authenticated presence', () => {
    const seen = new Date('2026-12-06T12:00:00Z');

    it('keeps users online past one poll and expires exactly at 30 minutes', () => {
        expect(BACKGROUND_SYNC_POLL_INTERVAL_MS).toBe(900_000);
        expect(BACKGROUND_SYNC_PRESENCE_TTL_MS).toBe(1_800_000);
        expect(getBackgroundSyncPresenceExpiresAt(seen).toISOString()).toBe('2026-12-06T12:30:00.000Z');
        expect(isBackgroundSyncOnline(seen, new Date('2026-12-06T12:15:00.000Z'))).toBe(true);
        expect(isBackgroundSyncOnline(seen, new Date('2026-12-06T12:29:59.999Z'))).toBe(true);
        expect(isBackgroundSyncOnline(seen, new Date('2026-12-06T12:30:00.000Z'))).toBe(false);
    });

    it('does not treat missing, invalid or future timestamps as online', () => {
        expect(isBackgroundSyncOnline(null, seen)).toBe(false);
        expect(isBackgroundSyncOnline(new Date('invalid'), seen)).toBe(false);
        expect(isBackgroundSyncOnline(new Date('2026-12-06T12:00:01Z'), seen)).toBe(false);
    });
});

describe('background sync deferred retries', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    const decide = (failure: Parameters<typeof getBackgroundSyncRetryDecision>[0]['failure'], attempt = 1) =>
        getBackgroundSyncRetryDecision({ failure, attempt, now });

    it('never retries explicit access or token failures despite retry headers or transient hints', () => {
        expect(decide({ status: 401, retryAfter: 30 })).toEqual({ retry: false, reason: 'auth-denied' });
        expect(decide({ status: 403, code: 'RATE_LIMITED' })).toEqual({ retry: false, reason: 'auth-denied' });
        expect(decide({ status: 503, code: 'Access denied' })).toEqual({ retry: false, reason: 'auth-denied' });
        expect(decide({ code: 'INVALID_TOKEN' })).toEqual({ retry: false, reason: 'auth-denied' });
        expect(decide({ status: 400, code: 'ETIMEDOUT' })).toEqual({ retry: false, reason: 'permanent' });
        expect(decide({ code: 'unknown' })).toEqual({ retry: false, reason: 'permanent' });
    });

    it('uses at least local backoff and respects both forms of Retry-After without shortening them', () => {
        expect(decide({ status: 429, retryAfter: '3600' })).toEqual({
            retry: true, retryAt: new Date('2026-12-06T13:00:00Z'), reason: 'rate-limit',
        });
        expect(decide({ status: 503, retryAfter: 'Sun, 06 Dec 2026 14:00:00 GMT' }, 3)).toEqual({
            retry: true, retryAt: new Date('2026-12-06T14:00:00Z'), reason: 'transient',
        });
        expect(decide({ status: 429, retryAfter: '2' }, 2)).toEqual({
            retry: true, retryAt: new Date('2026-12-06T12:05:00Z'), reason: 'rate-limit',
        });
        expect(decide({ code: 'ETIMEDOUT', retryAfter: 'invalid' })).toEqual({
            retry: true, retryAt: new Date('2026-12-06T12:01:00Z'), reason: 'transient',
        });
    });

    it('has a fixed retry budget and yields a restart-safe absolute timestamp', () => {
        const failure = { status: 429, retryAfter: 1200 };
        const decision = decide(failure, 3);
        expect(decision.retry).toBe(true);
        if (decision.retry) {
            const persisted = JSON.stringify({ retryAt: decision.retryAt });
            expect(new Date(JSON.parse(persisted).retryAt)).toEqual(new Date('2026-12-06T12:20:00Z'));
        }
        expect(decide(failure, BACKGROUND_SYNC_MAX_ATTEMPTS)).toEqual({ retry: false, reason: 'retry-exhausted' });
    });
});
