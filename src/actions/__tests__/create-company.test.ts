// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
    auth: vi.fn(), encrypt: vi.fn(), revalidate: vi.fn(),
    find: vi.fn(), create: vi.fn(), update: vi.fn(), addOwner: vi.fn(), setActive: vi.fn(), audit: vi.fn(),
}));
vi.mock('@/auth', () => ({ auth: f.auth }));
vi.mock('@/lib/crypto', () => ({ encrypt: f.encrypt }));
vi.mock('next/cache', () => ({ revalidatePath: f.revalidate }));
vi.mock('@/lib/db', () => ({ db: {
    company: { findUnique: f.find, create: f.create, update: f.update },
    userCompany: { create: f.addOwner },
    user: { update: f.setActive },
    companyAuditLog: { create: f.audit },
} }));
import { createCompany } from '../companies';

const input = (edrpou: string) => ({ edrpou, name: 'Синтетична компанія', customsToken: 'test-token' });

beforeEach(() => {
    vi.resetAllMocks();
    f.auth.mockResolvedValue({ user: { id: 'test-user' } });
    f.find.mockResolvedValue(null);
    f.encrypt.mockResolvedValue('test-ciphertext');
    f.create.mockResolvedValue({ id: 'new-company' });
});

it.each(['00123456', '0012345678'])('creates a company with complete code %s', async (code) => {
    expect(await createCompany(input(' ' + code + ' '))).toEqual({ success: true, companyId: 'new-company' });
    expect(f.find).toHaveBeenCalledWith({ where: { edrpou: code }, select: { id: true } });
    expect(f.create).toHaveBeenCalledWith({ data: {
        edrpou: code, name: 'Синтетична компанія', customsToken: 'test-ciphertext', isActive: true,
    } });
    expect(f.addOwner).toHaveBeenCalledWith({ data: {
        companyId: 'new-company', userId: 'test-user', role: 'OWNER', isActive: true,
    } });
});

it.each(['001234567', '00123456789', '00123456AB'])('rejects malformed %s before persistence', async (code) => {
    expect(await createCompany(input(code))).toEqual({ error: expect.stringMatching(/8 цифр.*10 цифр/) });
    expect(f.find).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
});

it('leaves an existing company unchanged and directs the user to the proper flow', async () => {
    f.find.mockResolvedValue({ id: 'existing-company' });
    expect(await createCompany(input('0012345678'))).toEqual({
        error: expect.stringContaining('відкрийте запрошення'),
    });
    expect(f.encrypt).not.toHaveBeenCalled();
    expect(f.update).not.toHaveBeenCalled();
    expect(f.addOwner).not.toHaveBeenCalled();
});

it('requires a signed-in account before looking up the identifier', async () => {
    f.auth.mockResolvedValue(null);
    expect(await createCompany(input('0012345678'))).toEqual({ error: 'Неавторизований доступ' });
    expect(f.find).not.toHaveBeenCalled();
});
