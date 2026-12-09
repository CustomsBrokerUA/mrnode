import { afterEach, describe, expect, it, vi } from 'vitest';
import { getUSDExchangeRateOnCalendarDate } from '../exchange-rates';

const { db, acquireOperationLock } = vi.hoisted(() => ({
    db: { $queryRaw: vi.fn(), $executeRaw: vi.fn() },
    acquireOperationLock: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ db }));
vi.mock('@/lib/operations', () => ({ acquireOperationLock }));

afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllGlobals();
});

describe('USD historical rate server action', () => {
    it('passes the literal date to the DB instead of a local midnight instant', async () => {
        db.$queryRaw.mockResolvedValue([{ rate: '41.53' }]);
        expect(await getUSDExchangeRateOnCalendarDate('20250330')).toBe(41.53);
        expect(db.$queryRaw).toHaveBeenCalledWith(expect.anything(), '2025-03-30', 'USD');
    });

    it('rejects a different effective date and caches only matching rates', async () => {
        db.$queryRaw.mockResolvedValue([]);
        acquireOperationLock.mockResolvedValue({ ok: true });
        const mockFetch = vi.fn().mockResolvedValue({
            ok: true,
            json: async () => [
                { cc: 'USD', rate: 41.53, exchangedate: '31.03.2025' },
                { cc: 'EUR', txt: 'Євро', rate: 43.47, exchangedate: '30.03.2025' },
            ],
        });
        vi.stubGlobal('fetch', mockFetch);
        expect(await getUSDExchangeRateOnCalendarDate('20250330')).toBeNull();
        expect(mockFetch).toHaveBeenCalledWith(expect.stringContaining('date=20250330'), expect.anything());
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(db.$executeRaw).toHaveBeenCalledWith(expect.anything(), '2025-03-30', 'EUR', 43.47, 'Євро');
    });
});
