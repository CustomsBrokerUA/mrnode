import { expect, it } from 'vitest';
import { customsWallClockCache, declarationEventTimes } from '../customs-event-times';

it('validates a Customs civil stamp without relying on the server or browser zone', () => {
    expect(customsWallClockCache('20261209T102557')?.toISOString()).toBe('2026-12-09T10:25:57.000Z');
    expect(customsWallClockCache('20260709T102557')?.toISOString()).toBe('2026-07-09T10:25:57.000Z');
    expect(customsWallClockCache('20260230T102557')).toBeNull();
    expect(customsWallClockCache('20261209T240000')).toBeNull();
    expect(customsWallClockCache('20261209')).toBeNull();
});

it('never invents a clearance time from an unrelated action or unavailable pr_date', () => {
    expect(declarationEventTimes([
        { actionName: '    Реєстрація митної декларації ', date: '09.12.2026 10:02:06' },
        { actionName: 'Перевірка правильності нарахування митних платежів', date: '09.12.2026 10:21:36' },
        { actionName: 'Завершення митного оформлення', date: '09.12.2026' },
    ])).toEqual({ registered: '09.12.2026 10:02:06', cleared: null });
});
