import { describe, expect, it } from 'vitest';
import { getReportPresetDates, getReportTrends } from '../report-periods';

describe('report calendar and chart range', () => {
    it('includes today and exactly 7 or 30 calendar dates across Kyiv midnight', () => {
        const now = new Date('2026-12-07T22:30:00.000Z');
        expect(getReportPresetDates('7d', now)).toEqual({ dateFrom: '2026-12-02', dateTo: '2026-12-08' });
        expect(getReportPresetDates('30d', now)).toEqual({ dateFrom: '2026-11-09', dateTo: '2026-12-08' });
    });

    it('handles leap years, a change of month and the 365-date preset', () => {
        const now = new Date('2024-03-31T21:30:00.000Z'); // April 1 in Kyiv after the DST change.
        expect(getReportPresetDates('month', now)).toEqual({ dateFrom: '2024-04-01', dateTo: '2024-04-01' });
        expect(getReportPresetDates('lastMonth', new Date('2024-03-10T10:00:00Z')))
            .toEqual({ dateFrom: '2024-02-01', dateTo: '2024-02-29' });
        const { dateFrom, dateTo } = getReportPresetDates('year', now);
        expect((Date.parse(dateTo) - Date.parse(dateFrom)) / 86_400_000 + 1).toBe(365);
    });

    it('uses exactly 30 graph dates for all-time totals without counting older entries', () => {
        const result = getReportTrends([
            { date: new Date('2026-11-08T16:00:00Z') },
            { date: new Date('2026-11-09T00:00:00Z') },
            { date: new Date('2026-12-08T23:59:59.999Z') },
        ], undefined, undefined, new Date('2026-12-07T22:30:00Z'));
        expect(result.cadence).toBe('day');
        expect(result.points).toHaveLength(30);
        expect(result.points[0]).toMatchObject({ date: '2026-11-09', count: 1 });
        expect(result.points.at(-1)).toMatchObject({ date: '2026-12-08', count: 1 });
        expect(result.points.reduce((n, p) => n + p.count, 0)).toBe(2);
    });

    it('places a selected declaration only once and uses the alternate selected timestamp when needed', () => {
        const d = (value: string) => new Date(value);
        const result = getReportTrends([
            { date: d('2026-12-02'), summary: { registeredDate: d('2026-12-03'), customsValue: 7 } },
            { date: d('2026-12-02'), summary: { registeredDate: d('2026-12-01'), customsValue: 11 } },
            { date: d('2026-12-08T23:59:59.999Z'), summary: null },
            { date: d('2026-12-09') },
        ], '2026-12-02', '2026-12-08T23:59:59.999Z');
        expect(result.points).toHaveLength(7);
        expect(result.points[0]).toEqual({ date: '2026-12-02', count: 1, customsValue: 11 });
        expect(result.points[1]).toEqual({ date: '2026-12-03', count: 1, customsValue: 7 });
        expect(result.points[6]).toEqual({ date: '2026-12-08', count: 1, customsValue: 0 });
        expect(result.points.reduce((n, p) => n + p.count, 0)).toBe(3);
    });

    it('groups long reports by UTC months across year boundaries', () => {
        const result = getReportTrends([{ date: new Date('2026-01-01T00:00:00Z') }],
            '2025-10-31', '2026-02-03T23:59:59.999Z');
        expect(result.cadence).toBe('month');
        expect(result.points.map(x => [x.date, x.count])).toEqual([
            ['2025-10-01', 0], ['2025-11-01', 0], ['2025-12-01', 0], ['2026-01-01', 1], ['2026-02-01', 0],
        ]);
    });
});
