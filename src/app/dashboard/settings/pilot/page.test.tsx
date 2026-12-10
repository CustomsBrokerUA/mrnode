import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import SettingsNavigationPilotPage from './page';
import { settingsNavigationPilotScope } from './pilot-access';
import { savePilotProfile, savePilotSync } from './actions';

const spy = vi.hoisted(() => ({ auth: vi.fn(), find: vi.fn(), redirect: vi.fn((href: string) => { throw new Error(href); }) }));
vi.mock('@/auth', () => ({ auth: spy.auth }));
vi.mock('@/lib/db', () => ({ db: { userCompany: { findFirst: spy.find } } }));
vi.mock('next/navigation', () => ({ redirect: spy.redirect, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('./pilot-google', () => ({ pilotGoogleSettings: async () => ({ enabled: false, linked: true, hasPassword: true }) }));
vi.mock('@/components/settings/google-account-section', () => ({ GoogleAccountSection: () => null }));
vi.mock('./actions', () => ({
    savePilotProfile: vi.fn(), savePilotPassword: vi.fn(), savePilotCustomsToken: vi.fn(),
    readPilotSync: vi.fn(async () => ({ success: true, settings: { autoSyncEnabled: true, showEeDeclarations: false,
        requestDelay: 1, chunkSize: 7, emailNotifications: {}, browserNotifications: false } })),
    savePilotSync: vi.fn(),
}));

const account = '0a000000-0000-4000-8000-000000000001';
const company = '0b000000-0000-4000-8000-000000000002';
const now = Date.parse('2026-12-10T10:00:00Z');
const on = {
    MRNODE_SETTINGS_NAV_PILOT: '1',
    MRNODE_SETTINGS_NAV_PILOT_USER_ID: account,
    MRNODE_SETTINGS_NAV_PILOT_COMPANY_ID: company,
    MRNODE_SETTINGS_NAV_PILOT_UNTIL: '2026-12-10T14:00:00Z',
};

describe('scope is off unless all settings are explicit and unexpired', () => {
    it('accepts the exact configured account and FOP for a short period', () => {
        expect(settingsNavigationPilotScope(on, now)).toEqual({ userId: account, companyId: company });
        expect(settingsNavigationPilotScope(on, Date.parse(on.MRNODE_SETTINGS_NAV_PILOT_UNTIL))).toBeNull();
    });
    it.each([
        { MRNODE_SETTINGS_NAV_PILOT: undefined },
        { MRNODE_SETTINGS_NAV_PILOT_USER_ID: 'all' },
        { MRNODE_SETTINGS_NAV_PILOT_COMPANY_ID: undefined },
        { MRNODE_SETTINGS_NAV_PILOT_UNTIL: '2026-12-10T14:00:00+02:00' },
        { MRNODE_SETTINGS_NAV_PILOT_UNTIL: '2026-12-10T24:00:00Z' },
        { MRNODE_SETTINGS_NAV_PILOT_UNTIL: '2026-12-12T14:00:00Z' },
    ])('rejects incomplete or invalid configuration %j', override => {
        expect(settingsNavigationPilotScope({ ...on, ...override }, now)).toBeNull();
    });
});

beforeEach(() => {
    vi.clearAllMocks();
    Object.entries(on).forEach(([key, val]) => vi.stubEnv(key, val));
    vi.stubEnv('MRNODE_SETTINGS_NAV_PILOT_UNTIL', new Date(Date.now() + 60 * 60 * 1000).toISOString());
    spy.auth.mockResolvedValue({ user: { id: account, activeCompanyId: 'stale-session-selection' } });
    spy.find.mockResolvedValue({ user: { email: 'fixture@example.invalid', fullName: 'Тестовий профіль', createdAt: new Date('2024-01-01') },
        company: { id: company, name: 'Тестовий ФОП', edrpou: '0123456789', customsToken: 'obfuscated-secret-never-rendered', isActive: true, createdAt: new Date('2024-01-01') } });
});
afterEach(() => vi.unstubAllEnvs());

const readPage = (section?: string | string[]) => SettingsNavigationPilotPage({ searchParams: Promise.resolve({ section }) });

describe('server page does not widen access', () => {
    it('returns to the old settings when disabled without reading account or company data', async () => {
        vi.stubEnv('MRNODE_SETTINGS_NAV_PILOT', '0');
        await expect(readPage()).rejects.toThrow('/dashboard/settings');
        expect(spy.auth).not.toHaveBeenCalled();
        expect(spy.find).not.toHaveBeenCalled();
    });
    it.each([null, { user: { id: 'different-account' } }])('returns to existing settings outside signed-in account %j', async value => {
        spy.auth.mockResolvedValueOnce(value);
        await expect(readPage('company')).rejects.toThrow('/dashboard/settings');
        expect(spy.find).not.toHaveBeenCalled();
    });
    it('checks active selection, active OWNER membership, and non-deleted company in the same read', async () => {
        spy.find.mockResolvedValueOnce(null);
        await expect(readPage('company')).rejects.toThrow('/dashboard/settings');
        expect(spy.find).toHaveBeenCalledWith({
            where: { userId: account, companyId: company, role: 'OWNER', isActive: true,
                user: { activeCompanyId: company }, company: { deletedAt: null, isActive: true } },
            select: { user: { select: { fullName: true, email: true, createdAt: true } },
                company: { select: { id: true, name: true, edrpou: true, customsToken: true, isActive: true, createdAt: true } } },
        });
    });
    it('falls back to the old page on read failure', async () => {
        spy.find.mockRejectedValueOnce(new Error('Database unavailable'));
        await expect(readPage()).rejects.toThrow('/dashboard/settings');
    });
    it.each([['appearance', 'Вигляд'], ['company', 'Компанія'], [undefined, 'Акаунт']])('renders editable navigation for %s', async (id, section) => {
        const page = await readPage(id);
        await act(async () => { render(page); });
        const nav = screen.getByRole('navigation', { name: 'Розділи налаштувань' });
        expect(within(nav).getByRole('link', { name: new RegExp(section) })).toHaveAttribute('aria-current', 'page');
        expect(within(nav).getByRole('link', { name: /Компанія/ })).toHaveAttribute('href', '/dashboard/settings/pilot?section=company');
        expect(screen.queryByRole('link', { name: 'До звичайних налаштувань' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Видалити акаунт/ })).not.toBeInTheDocument();
        expect(screen.queryByText('obfuscated-secret-never-rendered')).not.toBeInTheDocument();
        if (id === 'company') {
            expect(screen.getByDisplayValue('Тестовий ФОП')).toBeVisible();
            expect(await screen.findByRole('button', { name: 'Зберегти налаштування' })).toBeVisible();
        } else if (id === 'appearance') {
            expect(screen.getByText('Колонки Excel', { exact: true })).toBeVisible();
        } else {
            expect(screen.getByRole('button', { name: 'Зберегти зміни' })).toBeVisible();
            expect(screen.getByRole('heading', { name: 'Зміна пароля' })).toBeVisible();
        }
    });

    it('submits the profile form inside the Account tab', async () => {
        vi.mocked(savePilotProfile).mockResolvedValueOnce({ success: true, message: 'Тестовий профіль успішно збережено' });
        const page = await readPage();
        await act(async () => { render(page); });
        fireEvent.change(screen.getByDisplayValue('Тестовий профіль'), { target: { value: 'Нове тестове ім’я' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Зберегти зміни' })); });
        expect(vi.mocked(savePilotProfile).mock.calls[0][0].get('fullName')).toBe('Нове тестове ім’я');
        expect(screen.getByText('Тестовий профіль успішно збережено')).toBeVisible();
    });

    it('saves company settings from its own tab without hidden notification fields', async () => {
        vi.mocked(savePilotSync).mockResolvedValueOnce({ success: true, message: 'Тестові правила збережено' });
        const page = await readPage('company');
        await act(async () => { render(page); });
        const submit = await screen.findByRole('button', { name: 'Зберегти налаштування' });
        await act(async () => { fireEvent.click(submit); });
        const payload = vi.mocked(savePilotSync).mock.calls[0][0];
        expect(payload.get('requestDelay')).toBe('1');
        expect(payload.get('chunkSize')).toBe('7');
        expect(payload.has('emailNotifications.onSyncComplete')).toBe(false);
        expect(screen.getByText('Тестові правила збережено')).toBeVisible();
    });
});
