import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import SettingsPageClient from './page-client';
import { getSyncSettings, updateSyncSettings } from '@/actions/company-settings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/actions/user', () => ({ updateUserProfile: vi.fn(), changeUserPassword: vi.fn() }));
vi.mock('@/actions/company', () => ({ updateCustomsToken: vi.fn() }));
vi.mock('@/actions/company-settings', () => ({ getSyncSettings: vi.fn(), updateSyncSettings: vi.fn() }));
vi.mock('@/components/customs-token-instruction-modal', () => ({ default: () => null }));
vi.mock('@/components/settings/delete-account-section', () => ({ DeleteAccountSection: () => <p>Перевірка форми видалення</p> }));

const profile = { fullName: 'Синтетичний профіль', email: 'test@example.invalid', createdAt: new Date('2024-01-01') };
const company = { id: 'fixture-a', name: 'Тестова компанія', edrpou: '01020304', hasToken: true, isActive: true, createdAt: new Date('2024-01-01') };
const settings = {
    autoSyncEnabled: true, showEeDeclarations: true, requestDelay: 3, chunkSize: 14,
    emailNotifications: { onSyncComplete: false, onSyncError: false, onCriticalError: false },
    browserNotifications: false,
};

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(getSyncSettings).mockResolvedValue({ success: true, settings });
    vi.mocked(updateSyncSettings).mockResolvedValue({ success: true });
});

describe('settings user entry point', () => {
    it('opens account and Google together and does not fetch company sync settings there', () => {
        render(<SettingsPageClient userProfile={profile} companyInfo={{ ...company, role: 'OWNER' }} googleSection={<h3>Вхід через Google</h3>} />);
        const nav = screen.getByRole('navigation', { name: 'Розділи налаштувань' });
        expect(within(nav).getByRole('link', { name: /Акаунт/ })).toHaveAttribute('aria-current', 'page');
        expect(within(nav).getByRole('link', { name: /Вигляд/ })).toHaveAttribute('href', '/dashboard/settings?section=appearance');
        expect(screen.getByRole('heading', { name: 'Вхід через Google' })).toBeVisible();
        expect(screen.getByRole('heading', { name: 'Зміна пароля' })).toBeVisible();
        expect(screen.queryByRole('heading', { name: 'Активна компанія' })).not.toBeInTheDocument();
        expect(getSyncSettings).not.toHaveBeenCalled();
    });

    it('keeps export preferences and removes the no-op archive tab selector', () => {
        localStorage.setItem('archiveActiveTab', 'list60');
        render(<SettingsPageClient area="appearance" showExportSettings userProfile={profile} companyInfo={null} />);
        expect(screen.getByRole('heading', { name: 'Налаштування експорту' })).toBeVisible();
        expect(screen.getByText('Налаштувати попередній дашборд').closest('details')).not.toHaveAttribute('open');
        expect(screen.getByText('Тема оформлення')).toBeVisible();
        expect(screen.queryByText('Активна вкладка за замовчуванням')).not.toBeInTheDocument();
        expect(getSyncSettings).not.toHaveBeenCalled();
    });

    it('keeps the account recovery route visible when there is no local password', () => {
        render(<SettingsPageClient userProfile={profile} companyInfo={null} hasLocalPassword={false}
            googleSection={<div id="google-account">Google</div>} />);
        expect(screen.queryByRole('heading', { name: 'Зміна пароля' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'спочатку створіть пароль' })).toHaveAttribute('href', '#google-account');
    });

    it('keeps owner controls and sends the existing timing values even with advanced settings collapsed', async () => {
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={{ ...company, role: 'OWNER' }} />);
        const save = await screen.findByRole('button', { name: 'Зберегти налаштування' });
        expect(screen.getByText('Додаткові параметри завантаження').closest('details')).not.toHaveAttribute('open');
        expect(screen.queryByText(/Поки не реалізовано/)).not.toBeInTheDocument();
        await act(async () => { fireEvent.click(save); });
        const [payload, targetCompany] = vi.mocked(updateSyncSettings).mock.calls[0];
        expect(targetCompany).toBe(company.id);
        expect(payload.get('requestDelay')).toBe('3');
        expect(payload.get('chunkSize')).toBe('14');
        expect(payload.get('showEeDeclarations')).toBe('on');
    });

    it('shows company sync status without a legacy checkbox when token mode is on', async () => {
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={{ ...company, role: 'OWNER' }} automaticSyncOnly />);
        const message = await screen.findByText('Декларації оновлюються автоматично після підключення токена митниці.');
        expect(message).toBeVisible();
        expect(screen.queryByRole('checkbox', { name: /Увімкнути автоматичну синхронізацію/ })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Стан синхронізації' })).toHaveAttribute('href', '/dashboard/sync');
        expect(screen.getByRole('button', { name: 'Зберегти налаштування' })).toBeVisible();
    });

    it.each([['MEMBER', true], ['VIEWER', false]] as const)('renders the permitted controls for %s', async (role, canEditToken) => {
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={{ ...company, role }} />);
        expect(await screen.findByText('Ці параметри може змінити лише власник компанії.')).toBeVisible();
        expect(getSyncSettings).toHaveBeenCalledWith(company.id);
        expect(screen.queryByRole('button', { name: 'Зберегти налаштування' })).not.toBeInTheDocument();
        expect(Boolean(screen.queryByRole('heading', { name: 'Токен митниці' }))).toBe(canEditToken);
    });

    it('shows a direct link to companies when there is no active company', () => {
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={null} />);
        expect(screen.getByRole('link', { name: 'Мої компанії' })).toHaveAttribute('href', '/dashboard/companies');
        expect(getSyncSettings).not.toHaveBeenCalled();
    });
});
