// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
    auth: vi.fn(), encrypt: vi.fn(), revalidate: vi.fn(), id: vi.fn(),
    findCompany: vi.fn(), createCompany: vi.fn(), createMembership: vi.fn(),
    selectActive: vi.fn(), linkNewCompany: vi.fn(),
}));
vi.mock('@/auth', () => ({ auth: f.auth }));
vi.mock('@/lib/crypto', () => ({ encrypt: f.encrypt }));
vi.mock('next/cache', () => ({ revalidatePath: f.revalidate }));
vi.mock('@/lib/db', () => ({
    db: {
        user: { findUnique: f.id },
        $transaction: (work: (tx: unknown) => unknown) => work({
            company: { findUnique: f.findCompany, create: f.createCompany },
            userCompany: { create: f.createMembership },
            user: { updateMany: f.selectActive, update: f.linkNewCompany },
        }),
    },
}));
import { saveCompanyData } from '../actions';

const code = '00123456';
function form(create = false, identifier = code) {
    const fields = new FormData();
    fields.set('edrpou', identifier);
    if (create) {
        fields.set('companyName', 'Тестова компанія');
        fields.set('token', 'test-only');
    }
    return fields;
}

beforeEach(() => {
    vi.resetAllMocks();
    f.auth.mockResolvedValue({ user: { id: 'synthetic-user', email: 'owner@example.test' } });
    f.findCompany.mockResolvedValue({ id: 'synthetic-company' });
    f.selectActive.mockResolvedValue({ count: 1 });
});

it('selects an existing company only through an active authorized membership and leaves its settings alone', async () => {
    expect(await saveCompanyData({}, form())).toEqual({ success: true });
    expect(f.selectActive).toHaveBeenCalledExactlyOnceWith({
        where: {
            id: 'synthetic-user',
            companies: { some: {
                companyId: 'synthetic-company', isActive: true,
                role: { in: ['OWNER', 'MEMBER', 'VIEWER'] },
                company: { isActive: true, deletedAt: null },
            } },
        },
        data: { activeCompanyId: 'synthetic-company' },
    });
    expect(f.encrypt).not.toHaveBeenCalled();
    expect(f.createMembership).not.toHaveBeenCalled();
});

it('requires the invitation flow when the current membership is unavailable', async () => {
    f.selectActive.mockResolvedValue({ count: 0 });
    expect(await saveCompanyData({}, form())).toEqual({ error: expect.stringContaining('запрошення від власника') });
    expect(f.createMembership).not.toHaveBeenCalled();
    expect(f.createCompany).not.toHaveBeenCalled();
    expect(f.revalidate).not.toHaveBeenCalled();
});

it('creates a new company and owner only with name and token', async () => {
    f.findCompany.mockResolvedValue(null);
    expect(await saveCompanyData({}, form())).toEqual({ error: expect.stringContaining('назву й токен') });
    f.encrypt.mockResolvedValue('encrypted-test');
    f.createCompany.mockResolvedValue({ id: 'new-company' });
    expect(await saveCompanyData({}, form(true))).toEqual({ success: true });
    expect(f.createCompany).toHaveBeenCalledExactlyOnceWith({
        data: { name: 'Тестова компанія', edrpou: code, customsToken: 'encrypted-test' },
        select: { id: true },
    });
    expect(f.createMembership).toHaveBeenCalledExactlyOnceWith({
        data: { userId: 'synthetic-user', companyId: 'new-company', role: 'OWNER', isActive: true },
    });
});

it('does not grant access or reveal internal errors after a concurrent creation conflict', async () => {
    f.findCompany.mockResolvedValue(null);
    f.createCompany.mockRejectedValue({ code: 'P2002' });
    expect(await saveCompanyData({}, form(true))).toEqual({ error: expect.stringContaining('запрошення від власника') });
    expect(f.createMembership).not.toHaveBeenCalled();
    expect(f.linkNewCompany).not.toHaveBeenCalled();
    expect(f.selectActive).not.toHaveBeenCalled();
});

it('rejects unauthenticated onboarding before database work', async () => {
    f.auth.mockResolvedValue(null);
    expect(await saveCompanyData({}, form(true))).toEqual({ error: 'Неавторизований доступ' });
    expect(f.findCompany).not.toHaveBeenCalled();
});

it('keeps a ten-digit FOP code intact during the first login', async () => {
    f.findCompany.mockResolvedValue(null);
    f.encrypt.mockResolvedValue('encrypted-test');
    f.createCompany.mockResolvedValue({ id: 'new-company' });
    expect(await saveCompanyData({}, form(true, '0012345678'))).toEqual({ success: true });
    expect(f.findCompany).toHaveBeenCalledWith({ where: { edrpou: '0012345678' }, select: { id: true } });
    expect(f.createCompany).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ edrpou: '0012345678' }),
    }));
});

it('rejects a nine-digit code consistently before looking for the company', async () => {
    expect(await saveCompanyData({}, form(true, '001234567'))).toEqual({
        error: expect.stringMatching(/8 цифр.*10 цифр/),
    });
    expect(f.findCompany).not.toHaveBeenCalled();
});
