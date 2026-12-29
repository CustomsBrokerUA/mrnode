import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import SettingsPageClient from './page-client';
import { saveExcelPreference } from '@/actions/excel-preferences';
import { getSyncSettings, updateSyncSettings } from '@/actions/company-settings';
import { updateCustomsToken } from '@/actions/company';

const routing=vi.hoisted(() => ({ push:vi.fn(),refresh:vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => routing }));
vi.mock('@/actions/user', () => ({ updateUserProfile: vi.fn(), changeUserPassword: vi.fn() }));
vi.mock('@/actions/company', () => ({ updateCustomsToken: vi.fn() }));
vi.mock('@/actions/excel-preferences', () => ({ saveExcelPreference: vi.fn() }));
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
    it('exposes the modern settings workspace without reading or editing an unselected company', () => {
        const other = { ...company, id: 'fixture-b', name: 'Інша компанія' };
        render(<SettingsPageClient mobileCabinetRollout area="company" userProfile={profile} companyInfo={null}
            explicitCompanyScope companyOptions={[company, other]} />);
        const workspace = within(screen.getByRole('region', { name: 'Налаштування кабінету' }));
        expect(workspace.getByRole('heading', { name: 'Налаштування' })).toBeVisible();
        const nav = within(workspace.getByRole('navigation', { name: 'Розділи налаштувань' }));
        expect(nav.getByRole('link', { name: /Компанія/ })).toHaveAttribute('aria-current', 'page');
        expect(workspace.getByRole('combobox', { name: 'Компанія для налаштувань' })).toHaveValue('');
        expect(workspace.queryByRole('heading', { name: 'Токен митниці' })).not.toBeInTheDocument();
        expect(getSyncSettings).not.toHaveBeenCalled();
        expect(updateCustomsToken).not.toHaveBeenCalled();
    });

    it('asks for a company without displaying a token form or reading sync settings', () => {
        const other = { ...company, id: 'fixture-b', name: 'Інша компанія' };
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={null}
            explicitCompanyScope companyOptions={[company, other]}/>);
        const selector = screen.getByRole('combobox', { name: 'Компанія для налаштувань' });
        expect(selector).toHaveValue('');
        expect(screen.getByText('Виберіть компанію, щоб відкрити її налаштування.')).toBeVisible();
        expect(screen.queryByRole('heading', { name: 'Токен митниці' })).not.toBeInTheDocument();
        expect(getSyncSettings).not.toHaveBeenCalled();
        fireEvent.change(selector, { target: { value: other.id } });
        expect(routing.push).toHaveBeenCalledWith('/dashboard/settings?section=company&company=fixture-b');
    });

    it('limits the settings selector to company settings and submits only the named company', async () => {
        const a={...company,role:'OWNER' as const};
        const b={...a,id:'fixture-b',name:'Друга тестова компанія',edrpou:'01020305'};
        vi.mocked(updateCustomsToken).mockResolvedValue({success:true,message:'Оновлено'});
        const {rerender}=render(<SettingsPageClient key="personal" area="account" userProfile={profile} companyInfo={null}
            explicitCompanyScope companyOptions={[a,b]}/>);
        expect(screen.queryByRole('combobox',{name:'Компанія для налаштувань'})).not.toBeInTheDocument();
        expect(getSyncSettings).not.toHaveBeenCalled();
        await act(async()=>rerender(<SettingsPageClient key="a" area="company" userProfile={profile} companyInfo={a}
            explicitCompanyScope companyOptions={[a,b]}/>));
        const selector=screen.getByRole('combobox',{name:'Компанія для налаштувань'});
        expect(selector).toHaveValue(a.id);
        fireEvent.change(screen.getByPlaceholderText('Введіть новий токен'),{target:{value:'local-fake-old'}});
        fireEvent.change(selector,{target:{value:b.id}});
        expect(routing.push).toHaveBeenCalledWith('/dashboard/settings?section=company&company=fixture-b');
        await act(async()=>rerender(<SettingsPageClient key="b" area="company" userProfile={profile} companyInfo={b}
            explicitCompanyScope companyOptions={[a,b]}/>));
        expect(screen.getByPlaceholderText('Введіть новий токен')).toHaveValue('');
        expect(screen.getByText('Компанія:',{exact:true}).closest('p')).toHaveTextContent('Друга тестова компанія');
        fireEvent.change(screen.getByPlaceholderText('Введіть новий токен'),{target:{value:'local-fake-new'}});
        await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Оновити токен'})));
        expect(updateCustomsToken).toHaveBeenCalledWith(expect.any(FormData),'fixture-b',false,'selected');
        expect(getSyncSettings).toHaveBeenLastCalledWith('fixture-b','selected');
        await act(async()=>fireEvent.click(await screen.findByRole('button',{name:'Зберегти налаштування'})));
        expect(updateSyncSettings).toHaveBeenCalledWith(expect.any(FormData),'fixture-b','selected');
    });

    it('shows no dropdown for a sole accessible company or edit button for a viewer', async () => {
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={{...company, role:'VIEWER'}}
            explicitCompanyScope companyOptions={[company]}/>);
        expect(await screen.findByText(/Змінювати його може власник/)).toBeVisible();
        expect(screen.queryByRole('combobox',{name:'Компанія для налаштувань'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button',{name:'Оновити токен'})).not.toBeInTheDocument();
    });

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

    it('preserves the old browser order and waits for explicit save before storing it in the account', async () => {
        const oldColumns = JSON.stringify({ goodsCount: false });
        const oldOrder = JSON.stringify(['consignee', 'mrn', 'goodsCount']);
        localStorage.setItem('exportColumns', oldColumns);
        localStorage.setItem('exportColumnOrder', oldOrder);
        vi.mocked(saveExcelPreference).mockResolvedValue({ ok: true, storage: 'account', preset: null });
        render(<SettingsPageClient area="appearance" showExportSettings userProfile={profile} companyInfo={null}
            excelPreference={{ ok: true, storage: 'account', preset: null }} />);
        expect(saveExcelPreference).not.toHaveBeenCalled();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Зберегти шаблон Excel' })); });
        const [preset] = vi.mocked(saveExcelPreference).mock.calls[0] as [{ columns: string[]; order: string[] }];
        expect(preset.order.slice(0, 3)).toEqual(['consignee', 'mrn', 'goodsCount']);
        expect(preset.columns.slice(0, 2)).toEqual(['consignee', 'mrn']);
        expect(preset.columns).not.toContain('goodsCount');
        expect(localStorage.getItem('exportColumns')).toBe(oldColumns);
        expect(localStorage.getItem('exportColumnOrder')).toBe(oldOrder);
    });

    it('prefers a saved account preset over old browser settings and saves the selected columns to the account', async () => {
        localStorage.setItem('exportColumns', '{"mrn":false}');
        vi.mocked(saveExcelPreference).mockResolvedValue({ ok: true, storage: 'account', preset: null });
        render(<SettingsPageClient area="appearance" showExportSettings userProfile={profile} companyInfo={null}
            excelPreference={{ ok: true, storage: 'account', preset: { columns: ['mrn'], order: ['mrn', 'mdNumber'] } }} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Зберегти шаблон Excel' })); });
        expect(saveExcelPreference).toHaveBeenCalledWith({ columns: ['mrn'], order: ['mrn', 'mdNumber'] });
        expect(screen.getByText(/Шаблон збережено в акаунті/).closest('[role=status]')).toBeVisible();
        expect(localStorage.getItem('exportColumns')).toBe('{"mrn":false}');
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
        expect(payload.has('showEeDeclarations')).toBe(false);
        expect(screen.queryByRole('checkbox', { name: /декларації ЕЕ/ })).not.toBeInTheDocument();
        expect(screen.getByText(/Декларації ЕЕ наразі не відображаються.*залишаються в базі/)).toBeVisible();
    });

    it('shows company sync status without a legacy checkbox when token mode is on', async () => {
        render(<SettingsPageClient area="company" userProfile={profile} companyInfo={{ ...company, role: 'OWNER' }} automaticSyncOnly />);
        const message = await screen.findByText('Декларації оновлюються автоматично після підключення токена митниці.');
        expect(message).toBeVisible();
        expect(screen.queryByRole('checkbox', { name: /Увімкнути автоматичну синхронізацію/ })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Стан синхронізації' })).toHaveAttribute('href', '/dashboard/sync?company=fixture-a');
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
