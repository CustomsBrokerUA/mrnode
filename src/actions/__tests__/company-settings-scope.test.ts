import { beforeEach, describe, expect, it, vi } from 'vitest';
import { updateCustomsToken } from '../company';

const v = vi.hoisted(() => ({ access: vi.fn(), write: vi.fn(), encrypt: vi.fn() }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'user-a', email: 'fixture@example.invalid' } }) }));
vi.mock('@/lib/company-access', () => ({ getActiveCompanyWithAccess: v.access }));
vi.mock('@/lib/db', () => ({ db: { company: { update: v.write } } }));
vi.mock('@/lib/crypto', () => ({ encrypt: v.encrypt }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

function payload() {
    const form = new FormData();
    form.set('customsToken', 'synthetic-token');
    return form;
}

beforeEach(() => {
    vi.resetAllMocks();
    v.encrypt.mockResolvedValue('encrypted-fixture');
    v.write.mockResolvedValue({ id: 'company-a' });
});

describe('company token updates from the settings tabs', () => {
    it('does not touch a different company if the user switched tabs', async () => {
        v.access.mockResolvedValue({ success: true, companyId: 'company-b', role: 'OWNER' });
        expect(await updateCustomsToken(payload(), 'company-a')).toHaveProperty('error');
        expect(v.encrypt).not.toHaveBeenCalled();
        expect(v.write).not.toHaveBeenCalled();
    });

    it('preserves member rights for ordinary settings and rechecks them during the write', async () => {
        v.access.mockResolvedValue({ success: true, companyId: 'company-a', role: 'MEMBER' });
        expect(await updateCustomsToken(payload(), 'company-a')).toMatchObject({ success: true });
        expect(v.write).toHaveBeenCalledWith({
            where: { id: 'company-a', isActive: true, deletedAt: null, userCompanies: { some: {
                userId: 'user-a', isActive: true, role: { in: ['OWNER', 'MEMBER'] },
                user: { activeCompanyId: 'company-a' },
            } } },
            data: { customsToken: 'encrypted-fixture' },
        });
    });

    it.each([['MEMBER', true], ['VIEWER', false]])('keeps restricted saves unavailable to %s', async (role, ownerOnly) => {
        v.access.mockResolvedValue({ success: true, companyId: 'company-a', role });
        expect(await updateCustomsToken(payload(), 'company-a', ownerOnly)).toHaveProperty('error');
        expect(v.write).not.toHaveBeenCalled();
    });
});
