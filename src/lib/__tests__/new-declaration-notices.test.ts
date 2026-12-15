// @vitest-environment node
import { expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { getRecentNoticeDays, isNoticeEligibleDeclaration } from '../new-declaration-notices';

it('does not notify for the first check, backfill, long-gap recovery or recheck', () => {
    const last = new Date('2026-12-14T23:00:00Z');
    expect(getRecentNoticeDays('recent','2026-12-15',null,[])).toEqual([]);
    expect(getRecentNoticeDays('history','2026-12-15',last,[])).toEqual([]);
    expect(getRecentNoticeDays('recheck','2026-12-15',last,[])).toEqual([]);
    expect(getRecentNoticeDays('recent','2026-12-15',new Date('2026-12-12T23:00:00Z'),[])).toEqual([]);
    expect(getRecentNoticeDays('recent','2026-12-15',last,[])).toEqual(['2026-12-15']);
    expect(getRecentNoticeDays('recent','2026-12-15',last,[{day:'2026-12-14',verifiedAt:last}]))
        .toEqual(['2026-12-15','2026-12-14']);
});

it('requires a known clearance status, visible type and MRN', () => {
    expect(isNoticeEligibleDeclaration('CLEARED','26UA209150990030D0','ІМ / 40 / ДЕ')).toBe(true);
    for(const type of [undefined,'TS','ІМ 40 ЕЕ','ІМ ПД']) {
        expect(isNoticeEligibleDeclaration('CLEARED','26UA209150990030D0',type)).toBe(false);
    }
    expect(isNoticeEligibleDeclaration('CLEARED','26TS990030D0','ІМ 40 ДЕ')).toBe(false);
    expect(isNoticeEligibleDeclaration('PROCESSING','26UA209150990030D0','ІМ 40 ДЕ')).toBe(false);
    expect(isNoticeEligibleDeclaration('CLEARED',undefined,'ІМ 40 ДЕ')).toBe(false);
});
