// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ membership: vi.fn(), query: vi.fn(), active: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'tester', email: 'tester@example.invalid', activeCompanyId: 'header' } }) }));
vi.mock('@/lib/db', () => ({ db: { userCompany: { findFirst: m.membership }, $queryRaw: m.query } }));
vi.mock('@/lib/company-access', () => ({ getActiveCompanyWithAccess: m.active }));
import { getPeriodsLoadingStatus } from '@/actions/declarations';

beforeEach(() => { vi.resetAllMocks(); });

it('aggregates periods using only the selected authorized company', async () => {
    m.membership.mockResolvedValue({ companyId: 'selected' });
    m.query.mockResolvedValue([{ idx: 0, count: BigInt(2), fulldatacount: BigInt(1) }]);
    const result = await getPeriodsLoadingStatus(7, 'selected');
    expect(result.periods?.[0]).toMatchObject({ status: 'partial', count: 2, fullDataCount: 1 });
    expect(m.membership).toHaveBeenCalledWith({
        where: { userId: 'tester', companyId: 'selected', isActive: true, company: { isActive: true, deletedAt: null } },
        select: { companyId: true },
    });
    expect(m.query.mock.calls[0][0].values).toContain('selected');
    expect(m.query.mock.calls[0][0].values).not.toContain('header');
    expect(m.active).not.toHaveBeenCalled();
});

it('does not aggregate for revoked membership or an invalid period', async () => {
    m.membership.mockResolvedValue(null);
    expect(await getPeriodsLoadingStatus(7, 'selected')).toHaveProperty('error');
    expect(await getPeriodsLoadingStatus(0, 'selected')).toHaveProperty('error');
    expect(m.membership).toHaveBeenCalledTimes(1);
    expect(m.query).not.toHaveBeenCalled();
    expect(m.active).not.toHaveBeenCalled();
});
