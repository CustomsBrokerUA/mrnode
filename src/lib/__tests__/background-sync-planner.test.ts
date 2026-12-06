// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { countUnverifiedDays, selectBackgroundSyncList } from '../background-sync-planner';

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
