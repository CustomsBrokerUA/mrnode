import { afterEach, describe, expect, it, vi } from 'vitest';
import { getUSDExchangeRateForDate } from '../nbu-api';

const getUSDExchangeRateOnCalendarDate = vi.hoisted(() => vi.fn());
vi.mock('@/actions/exchange-rates', () => ({ getUSDExchangeRateOnCalendarDate }));

afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllGlobals();
});

describe('strict declaration-date USD rate', () => {
    const strict = { fallbackToCurrent: false };

    it('passes the original calendar day to the server runtime without an instant conversion', async () => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        getUSDExchangeRateOnCalendarDate.mockResolvedValue(41.53);
        expect(await getUSDExchangeRateForDate('20250330T000025', strict)).toBe(41.53);
        expect(getUSDExchangeRateOnCalendarDate).toHaveBeenCalledWith('20250330');
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([null, '---', '20250229', '31.02.2025'])('does not look up invalid/missing dates (%s)', async (date) => {
        const fetch = vi.fn();
        vi.stubGlobal('fetch', fetch);
        expect(await getUSDExchangeRateForDate(date, strict)).toBeNull();
        expect(getUSDExchangeRateOnCalendarDate).not.toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
    });

    it('never requests the current rate if the requested day is unavailable', async () => {
        getUSDExchangeRateOnCalendarDate.mockResolvedValue(null);
        const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
        vi.stubGlobal('fetch', fetch);
        expect(await getUSDExchangeRateForDate('2025-01-16', strict)).toBeNull();
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch).toHaveBeenCalledWith(expect.stringContaining('date=20250116'), expect.any(Object));
    });

    it.each([['16.01.2025', 41.53], ['17.01.2025', null]])('accepts only an exact dated NBU fallback (%s)', async (date, expected) => {
        getUSDExchangeRateOnCalendarDate.mockRejectedValue(new Error('action unavailable'));
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [{ cc: 'USD', rate: 41.53, exchangedate: date }],
        }));
        expect(await getUSDExchangeRateForDate('20250116', strict)).toBe(expected);
    });
});
