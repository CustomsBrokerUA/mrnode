import { describe, expect, it } from 'vitest';
import { canRestoreByMrn, getRestoreFilterDates, parseRestoreFilter, restoreAgeFloor } from '../declaration-restore-policy';

describe('restoration calendar policy', () => {
    it('uses a rolling Kyiv three-year boundary without changing the declaration import limit', () => {
        const now = new Date('2026-12-06T05:00Z');
        expect(restoreAgeFloor(now).toISOString()).toBe('2023-12-05T22:00:00.000Z');
        expect(canRestoreByMrn({ archiveDate: new Date('2023-12-05T21:59:59.999Z'), mrn: '23UA500001000127U1' }, now)).toBe(false);
        expect(canRestoreByMrn({ archiveDate: new Date('2023-12-05T22:00:00Z'), mrn: '23UA500001000127U1' }, now)).toBe(true);
        expect(canRestoreByMrn({ archiveDate: now, mrn: null }, now)).toBe(false);
    });
    it('clamps leap day back and filters one civil day across a daylight-saving change', () => {
        expect(restoreAgeFloor(new Date('2028-02-29T12:00Z')).toISOString()).toBe('2025-02-27T22:00:00.000Z');
        const { start, end } = getRestoreFilterDates({ basis: 'archive', from: '2026-03-29', to: '2026-03-29' });
        expect(end!.getTime() - start!.getTime()).toBe(23 * 60 * 60_000);
        expect(parseRestoreFilter({ basis: 'archive', from: '2026-02-29' })).toBeNull();
        expect(parseRestoreFilter({ basis: 'deleted', from: '2026-12-07', to: '2026-12-06' })).toBeNull();
    });
});
