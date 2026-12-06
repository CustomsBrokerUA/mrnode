// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { countUnverifiedDays, getBackgroundSyncRecheckState, rememberBackgroundSyncListKind, selectBackgroundSyncList } from '../background-sync-planner';

const now = new Date('2026-12-06T12:00:00Z');
const base = { now, lastSeenAt: now, lastRecentAt: null, lastListKind: null, checkpoints: [] };
const checked = (day: string, closed = true) => ({ day, closed, verifiedAt: now, retryAt: null });

describe('persisted date coverage', () => {
    it('starts with the most recent week, then extends without repeating verified days', () => {
        const first = selectBackgroundSyncList(base);
        expect(first?.kind).toBe('recent');
        expect(first?.days).toEqual(['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01', '2026-11-30']);
        const next = selectBackgroundSyncList({ ...base, lastRecentAt: now, lastListKind: 'recent',
            checkpoints: first!.days.map((day) => checked(day, day !== '2026-12-06')) });
        expect(next?.kind).toBe('history');
        expect(next?.days[0]).toBe('2026-11-29');
    });

    it('rechecks yesterday after an offline return and leaves old saved history outside the request plan', () => {
        const midnight = new Date('2026-12-06T22:05:00Z'); // Dec 7 in Kyiv
        const next = selectBackgroundSyncList({ ...base, now: midnight, lastSeenAt: midnight,
            checkpoints: [checked('2026-12-06', false), checked('2026-12-05'), checked('2018-01-01')] });
        expect(next?.days).toEqual(['2026-12-07', '2026-12-06']);
        const old = checked('2018-01-01');
        expect(countUnverifiedDays(midnight, [old])).toBe(countUnverifiedDays(midnight, []));
    });

    it('does not pretend an unsuccessful day was checked, or run it before its deferred time', () => {
        const retryAt = new Date(now.getTime() + 60_000);
        const missed = { day: '2026-12-04', closed: false, verifiedAt: null, retryAt };
        const candidate = selectBackgroundSyncList({ ...base, checkpoints: [missed] });
        expect(candidate?.days).toEqual(['2026-12-06', '2026-12-05']);
        expect(countUnverifiedDays(now, [missed])).toBe(countUnverifiedDays(now, []));
    });

    it('allows history to progress while online refreshes are due', () => {
        const checkpoints = ['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01', '2026-11-30']
            .map((day) => checked(day, day !== '2026-12-06'));
        const options = { ...base, lastRecentAt: new Date(now.getTime() - 16 * 60_000), checkpoints };
        expect(selectBackgroundSyncList({ ...options, lastListKind: 'recent' })?.kind).toBe('history');
        expect(selectBackgroundSyncList({ ...options, lastListKind: 'history' })?.days).toEqual(['2026-12-06', '2026-12-05']);
    });
});

describe('bounded rechecks', () => {
    const firstWeek = ['2026-12-06', '2026-12-05', '2026-12-04', '2026-12-03', '2026-12-02', '2026-12-01', '2026-11-30']
        .map((day, index) => checked(day, index > 0));
    const staleAt = new Date('2026-12-03T11:00:00Z');
    const stale = (day: string) => ({ ...checked(day), verifiedAt: staleAt });

    it('prioritizes the first week and alternates historical lanes without sacrificing freshness', () => {
        const checkpoints = [...firstWeek, stale('2026-11-28'), stale('2026-11-27'), stale('2026-11-21')];
        const options = { ...base, lastRecentAt: new Date(now.getTime() - 16 * 60_000), checkpoints };
        expect(selectBackgroundSyncList({ ...options, checkpoints: [stale('2026-11-28')] })?.days)
            .toEqual(firstWeek.map(x => x.day));
        const kinds: string[] = [];
        let lastListKind: string | null = null;
        for (let i = 0; i < 6; i++) {
            const list = selectBackgroundSyncList({ ...options, lastListKind });
            expect(list).not.toBeNull();
            if (list?.kind === 'recheck') expect(list.days).toEqual(['2026-11-28', '2026-11-27']);
            kinds.push(list!.kind);
            lastListKind = rememberBackgroundSyncListKind(list!.kind, lastListKind);
        }
        expect(kinds).toEqual(['recent', 'history', 'recent', 'recheck', 'recent', 'history']);
    });

    it('keeps historical coverage separate from a deferred failed recheck', () => {
        const good = stale('2026-11-28');
        const retryAt = new Date(now.getTime() + 60_000);
        const failed = { ...good, retryAt };
        const checkpoints = [...firstWeek, failed];
        expect(countUnverifiedDays(now, checkpoints)).toBe(countUnverifiedDays(now, [...firstWeek, good]));
        expect(getBackgroundSyncRecheckState(now, checkpoints)).toEqual({ nextAt: retryAt, retryingDays: 1 });
        expect(selectBackgroundSyncList({ ...base, lastListKind: 'recent-after-history', checkpoints })?.kind).toBe('history');
    });

    it('schedules an already-checked day after 48 hours and omits days outside the horizon or import floor', () => {
        const verifiedAt = new Date('2026-12-05T12:00:00Z');
        expect(getBackgroundSyncRecheckState(now, [...firstWeek, stale('2026-11-21'), { ...checked('2026-11-28'), verifiedAt }]))
            .toEqual({ nextAt: new Date('2026-12-07T12:00:00Z'), retryingDays: 0 });
        const january = new Date('2026-01-02T12:00:00Z');
        const rows = ['2026-01-02', '2026-01-01', '2025-12-31', '2025-12-30', '2025-12-29', '2025-12-28', '2025-12-27', '2022-12-31']
            .map((day, index) => ({ ...checked(day, index > 0), verifiedAt: index === 7 ? new Date('2025-12-28') : january }));
        expect(selectBackgroundSyncList({ now: january, lastSeenAt: january, lastRecentAt: january, lastListKind: 'recent-after-history', checkpoints: rows })?.days)
            .not.toContain('2022-12-31');
    });
});
