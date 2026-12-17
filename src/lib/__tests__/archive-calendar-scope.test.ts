// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getArchiveFormContext } = vi.hoisted(() => ({ getArchiveFormContext: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormContext }));

import { useFixedArchiveCalendar } from '@/lib/report-dates-filters-pilot';
import { getArchiveDayBound } from '@/lib/report-periods';

describe('calendar for the explicitly scoped archive and Excel', () => {
    beforeEach(() => getArchiveFormContext.mockReset());

    it.each([['own'], ['other'], ['own', 'other']].map(ids => ({ ids })))(
        'keeps both day edges for $ids without reading the header company',
        async ({ ids }) => {
            const fixed = await useFixedArchiveCalendar(true, true, ids);
            expect(getArchiveDayBound('2026-11-20', 'start', fixed).toISOString()).toBe('2026-11-20T00:00:00.000Z');
            expect(getArchiveDayBound('2026-11-20', 'end', fixed).toISOString()).toBe('2026-11-20T23:59:59.999Z');
            expect(getArchiveFormContext).not.toHaveBeenCalled();
        }
    );

    it('skips calendar lookups if there is neither a range nor an Excel preview', async () => {
        expect(await useFixedArchiveCalendar(false, false, ['own'])).toBe(false);
        expect(await useFixedArchiveCalendar(false, true, ['own'])).toBe(false);
        expect(getArchiveFormContext).not.toHaveBeenCalled();
    });

    it('keeps the old one-company pilot rule in the fallback', async () => {
        getArchiveFormContext.mockResolvedValue({ companyId: 'own' });
        expect(await useFixedArchiveCalendar(true, false, ['own'])).toBe(true);
        expect(await useFixedArchiveCalendar(true, false, ['other'])).toBe(false);
        expect(await useFixedArchiveCalendar(true, false, ['own', 'other'])).toBe(false);
        expect(getArchiveFormContext).toHaveBeenCalledTimes(2);
    });
});
