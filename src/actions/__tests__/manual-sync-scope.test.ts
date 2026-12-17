// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    auth: vi.fn(), member: vi.fn(), count: vi.fn(), history: vi.fn(), cancel: vi.fn(), active: vi.fn(),
    decrypt: vi.fn(), customs: vi.fn(), revalidate: vi.fn(),
}));
vi.mock('@/auth', () => ({ auth: m.auth }));
vi.mock('@/lib/db', () => ({ db: {
    userCompany: { findFirst: m.member }, company: { count: m.count },
    syncHistory: { findMany: m.history }, syncJob: { updateMany: m.cancel },
} }));
vi.mock('@/lib/company-access', () => ({
    getActiveCompanyFullAccess: m.active, getActiveCompanyWithAccess: m.active,
}));
vi.mock('@/lib/crypto', () => ({ decrypt: m.decrypt }));
vi.mock('@/lib/customs-api', () => ({ CustomsService: m.customs }));
vi.mock('next/cache', () => ({ revalidatePath: m.revalidate }));
import { cancelSyncJob, fetchDeclarationDetail, getSyncHistory } from '@/actions/sync';

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', undefined);
    m.auth.mockResolvedValue({ user: { id: 'synthetic-user', email: 'synthetic@example.invalid', activeCompanyId: 'header' } });
    m.member.mockResolvedValue({ role: 'MEMBER', company: { id: 'picked', edrpou: '00000001', customsToken: 'not-a-real-token' } });
    m.history.mockResolvedValue([]);
    m.cancel.mockResolvedValue({ count: 1 });
});
afterEach(() => vi.unstubAllEnvs());

describe('explicit reserve sync scope', () => {
    it('reads only the selected company and does not select its token for history', async () => {
        expect(await getSyncHistory(4, 'picked')).toEqual({ success: true, history: [] });
        expect(m.member.mock.calls[0][0]).toMatchObject({
            where: { userId: 'synthetic-user', companyId: 'picked', isActive: true, company: { isActive: true, deletedAt: null } },
            select: { company: { select: { customsToken: false } } },
        });
        expect(m.history).toHaveBeenCalledWith(expect.objectContaining({ where: { companyId: 'picked' }, take: 4 }));
        expect(m.active).not.toHaveBeenCalled();
    });
    it('binds cancellation to the confirmed job, company and current operator membership', async () => {
        expect(await cancelSyncJob('picked', 'one-job')).toEqual({ success: true });
        expect(m.cancel).toHaveBeenCalledExactlyOnceWith({
            where: { id: 'one-job', companyId: 'picked', status: 'processing',
                company: { isActive: true, deletedAt: null,
                    userCompanies: { some: { userId: 'synthetic-user', isActive: true, role: { in: ['OWNER', 'MEMBER'] } } } } },
            data: { status: 'cancelled', cancelledAt: expect.any(Date) },
        });
        m.cancel.mockResolvedValueOnce({ count: 0 });
        expect(await cancelSyncJob('picked', 'old-job')).toHaveProperty('error');
        expect(m.active).not.toHaveBeenCalled();
    });
    it('does not use other companies if the selected membership disappeared', async () => {
        m.member.mockResolvedValue(null);
        expect(await fetchDeclarationDetail('synthetic', 'picked')).toHaveProperty('error');
        expect(await getSyncHistory(4, 'picked')).toHaveProperty('error');
        expect(await cancelSyncJob('picked', 'one-job')).toHaveProperty('error');
        expect(m.active).not.toHaveBeenCalled();
        expect(m.decrypt).not.toHaveBeenCalled();
        expect(m.customs).not.toHaveBeenCalled();
        expect(m.cancel).not.toHaveBeenCalled();
    });
    it('blocks direct writes for companies already covered by automatic sync', async () => {
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', 'picked');
        m.count.mockResolvedValue(1);
        expect(await fetchDeclarationDetail('synthetic', 'picked')).toHaveProperty('error', expect.stringMatching(/автоматично/));
        expect(m.decrypt).not.toHaveBeenCalled();
        expect(m.customs).not.toHaveBeenCalled();
    });
});
