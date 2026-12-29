import React, { useContext } from 'react';
import { ScopedBackgroundSync } from '@/components/company-background-sync';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DashboardLayoutClient from '../layout-client';

const mock = vi.hoisted(() => ({
    path: '/dashboard/archive',
    current: 'fop',
    mobile: true,
    companyCount: 2,
    width: undefined as number | undefined,
    router: { push: vi.fn(), refresh: vi.fn() },
    sync: vi.fn(),
    driverMount: vi.fn(),
    driverUnmount: vi.fn(),
    switchCompany: vi.fn(),
    logout: vi.fn(),
}));
vi.mock('next/navigation', () => ({ usePathname: () => mock.path, useRouter: () => mock.router }));
vi.mock('@/actions/logout', () => ({ logout: mock.logout }));
vi.mock('@/actions/companies', () => ({
    getUserCompanies: async () => ({
        success: true,
        companies: [
            { id: 'fop', name: 'Довга пілотна назва ФОП', isActiveCompany: mock.current === 'fop', edrpou: '0000000001', role: 'OWNER', declarationsCount: 1 },
            { id: 'outside', name: 'Інша компанія', isActiveCompany: mock.current === 'outside', edrpou: '0000000002', role: 'OWNER', declarationsCount: 0 },
        ].slice(0, mock.companyCount),
    }),
    setActiveCompany: mock.switchCompany,
    acceptInvitation: vi.fn(),
    rejectInvitation: vi.fn(),
}));
vi.mock('@/actions/notifications', () => ({
    getUserNotifications: async () => ({ notifications: [
        { id: 'one', title: 'Оновлення', message: 'Тестове сповіщення', read: false, status: 'notice', dismissedAt: null, createdAt: '2026-12-07T10:00:00Z' },
    ], unreadCount: 1, hasMore: false }),
    dismissNotification: vi.fn(),
    respondToNotificationInvitation: vi.fn(),
    markNotificationAsRead: vi.fn(),
}));
vi.mock('@/actions/sync-incremental', () => ({ syncFromLastSync: mock.sync, triggerAutoSyncOnLogin: mock.sync }));
vi.mock('@/actions/exchange-rates', () => ({ getExchangeRatesForDate: vi.fn(async () => []) }));
vi.mock('@/components/exchange-rates-modal', () => ({ default: () => null }));
vi.mock('@/components/global-sync-progress', () => ({ default: () => <p>Глобальний ручний прогрес</p> }));
vi.mock('@/components/background-sync-indicator', () => ({ default: ({ onDisabled }: { onDisabled?: () => void }) =>
    <button type="button" onClick={() => onDisabled?.()}>Вимкнений фоновий режим</button> }));
vi.mock('@/components/company-switching-loader', () => ({ default: () => null }));
vi.mock('@/components/account-online-sync', () => ({ default: function MockAccountDriver() {
    React.useEffect(() => {mock.driverMount();return () => mock.driverUnmount();},[]);
    return <span data-testid="account-driver" />;
} }));

const fop = { fullName: 'Демо', email: 'audit@example.invalid', activeCompanyId: 'fop', company: { name: 'Довга пілотна назва ФОП' } };
const legacyCompany = { ...fop, activeCompanyId: 'outside', company: { name: 'Інша компанія' } };
function SyncScope() {
    const scope = useContext(ScopedBackgroundSync);
    return <output aria-label="Компанія синхронізації">{scope === null ? 'Без глобальної компанії' : scope ?? 'Резерв'}</output>;
}
function Page({ mobilePilotCompanyId, outside = false, mobileCabinetRollout, automaticSyncOnly, showHeaderCompanyPicker }: {
    mobilePilotCompanyId?: string; outside?: boolean; mobileCabinetRollout?: boolean; automaticSyncOnly?: boolean; showHeaderCompanyPicker?: boolean;
}) {
    return <DashboardLayoutClient userProfile={outside ? legacyCompany : fop} mobilePilotCompanyId={mobilePilotCompanyId}
        mobileCabinetRollout={mobileCabinetRollout} automaticSyncOnly={automaticSyncOnly} showHeaderCompanyPicker={showHeaderCompanyPicker}>
        <SyncScope />
        <h2>Архів для перевірки</h2>
    </DashboardLayoutClient>;
}

beforeEach(() => {
    mock.path = '/dashboard/archive';
    mock.current = 'fop';
    mock.mobile = true;
    mock.companyCount = 2;
    mock.width = undefined;
    vi.clearAllMocks();
    mock.switchCompany.mockImplementation(async (companyId: string) => {
        mock.current = companyId;
        return { success: true, companyId };
    });
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: mock.width === undefined ? mock.mobile : query === '(width < 768px)' ? mock.width < 768 : mock.width <= 1023,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
    }));
});

afterEach(() => { vi.unstubAllGlobals(); });

describe('mobile workspace scope and controls', () => {
    it('uses one accessible menu panel and opens only sync status by navigation', async () => {
        const { rerender } = render(<Page mobilePilotCompanyId="fop" />);
        const trigger = await screen.findByRole('button', { name: 'Меню кабінету' });
        trigger.focus();
        fireEvent.click(trigger);
        const sheet = screen.getByRole('dialog', { name: 'Меню кабінету' });
        expect(within(sheet).getByRole('button', { name: 'Закрити панель' })).toHaveFocus();
        expect(screen.getByRole('main')).toHaveStyle({ overflow: 'hidden' });
        const sync = within(sheet).getByRole('link', { name: 'Стан синхронізації' });
        expect(sync).toHaveAttribute('href', '/dashboard/sync');
        const companies = within(sheet).getByRole('link', { name: 'Мої компанії' });
        expect(companies).toHaveAttribute('href', '/dashboard/companies');
        const icon = companies.querySelector('svg');
        expect(icon).toHaveAttribute('aria-hidden', 'true');
        expect(icon).toHaveAttribute('width', '19');
        expect(icon).toHaveAttribute('height', '19');
        expect(screen.getByRole('link', { name: 'Архів МД' })).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByTitle('Синхронізувати з останнього завантаження')).not.toBeInTheDocument();
        fireEvent(sheet, new Event('cancel', { cancelable: true }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
        expect(screen.getByRole('main').style.overflow).toBe('');
        expect(mock.sync).not.toHaveBeenCalled();

        fireEvent.click(trigger);
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        mock.path = '/dashboard/sync';
        await act(async () => { rerender(<Page mobilePilotCompanyId="fop" />); });
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByRole('main').style.overflow).toBe('');
    });

    it('uses actual notification and company lists and drops pilot UI after a verified switch', async () => {
        render(<Page mobilePilotCompanyId="fop" />);
        fireEvent.click(await screen.findByRole('button', { name: /Сповіщення: непрочитаних 1/i }));
        const notices = screen.getByRole('dialog', { name: 'Сповіщення' });
        expect(within(notices).getByText('Тестове сповіщення')).toBeInTheDocument();
        fireEvent.click(within(notices).getByRole('button', { name: 'Закрити панель' }));

        fireEvent.click(await screen.findByRole('button', { name: /Активна компанія: Довга/ }));
        const company = screen.getByRole('dialog', { name: 'Активна компанія' });
        expect(within(company).getByRole('button', { name: /Довга пілотна назва/ })).toBeDisabled();
        fireEvent.click(within(company).getByRole('button', { name: /Інша компанія/ }));
        await waitFor(() => expect(mock.switchCompany).toHaveBeenCalledWith('outside'));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Меню кабінету' })).not.toBeInTheDocument());
        expect(screen.getByRole('link', { name: 'Відкрити синхронізацію' })).toHaveAttribute('href', '/dashboard/sync');
        expect(mock.router.refresh).toHaveBeenCalled();
    });

    it('uses legacy controls on desktop, without server approval, or when the active company differs', async () => {
        mock.mobile = false;
        const { rerender } = render(<Page mobilePilotCompanyId="fop" />);
        const quickLink = await screen.findByRole('link', { name: 'Відкрити синхронізацію' });
        expect(quickLink).toHaveAttribute('href', '/dashboard/sync');
        fireEvent.click(quickLink);
        fireEvent.click(screen.getByRole('button', { name: 'Вимкнений фоновий режим' }));
        expect(mock.sync).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', { name: 'Меню кабінету' })).not.toBeInTheDocument();
        mock.mobile = true;
        mock.current = 'outside';
        await act(async () => { rerender(<Page outside />); });
        expect(screen.queryByRole('button', { name: 'Меню кабінету' })).not.toBeInTheDocument();
    });

    it.each([320, 375, 430, 767, 767.5])('uses the cabinet at %spx even without an archive/personal pilot', async (width) => {
        mock.width = width;
        mock.current = 'outside';
        render(<Page outside mobileCabinetRollout automaticSyncOnly />);
        const trigger = await screen.findByRole('button', { name: 'Меню кабінету' });
        fireEvent.click(trigger);
        const sheet = screen.getByRole('dialog', { name: 'Меню кабінету' });
        expect(within(sheet).getByRole('link', { name: 'Стан синхронізації' })).toBeVisible();
        expect(within(sheet).queryByRole('button', { name: 'Синхронізувати з останнього завантаження' })).toBeNull();
        expect(document.querySelector('[data-mobile-workspace-pilot]')).toBeNull();
    });

    it.each([768, 1023, 1280])('retains the existing header at %spx when rollout is enabled', async (width) => {
        mock.width = width;
        render(<Page mobileCabinetRollout automaticSyncOnly />);
        expect(await screen.findByRole('heading', { name: 'Панель керування' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Меню кабінету' })).toBeNull();
    });

    it.each([375, 1280])('shows the only company as text rather than a switcher at %spx', async (width) => {
        mock.companyCount = 1;
        mock.width = width;
        render(<Page mobileCabinetRollout automaticSyncOnly />);
        const header = screen.getByRole('banner');
        const company = await within(header).findByText('Довга пілотна назва ФОП');
        expect(company.closest('button')).toBeNull();
        expect(within(header).queryByRole('button', { name: /Активна компанія/ })).not.toBeInTheDocument();
        if (width < 768) fireEvent.click(within(header).getByRole('button', { name: 'Меню кабінету' }));
        expect(screen.getByRole('link', { name: 'Мої компанії' })).toHaveAttribute('href', '/dashboard/companies');
        expect(mock.switchCompany).not.toHaveBeenCalled();
    });

    it.each([320, 390, 1280])('hides the header switch without changing menu or scoped synchronization at %spx', async width => {
        mock.width = width;
        const { rerender } = render(<Page mobileCabinetRollout automaticSyncOnly showHeaderCompanyPicker={false} />);
        expect(await screen.findByRole('heading', { name: 'Архів для перевірки' })).toBeVisible();
        const header = screen.getByRole('banner');
        expect(within(header).queryByText('Довга пілотна назва ФОП')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Компанія синхронізації')).toHaveTextContent('Без глобальної компанії');
        if (width < 768) fireEvent.click(within(header).getByRole('button', { name: 'Меню кабінету' }));
        expect(screen.getByRole('link', { name: 'Мої компанії' })).toHaveAttribute('href', '/dashboard/companies');
        expect(mock.switchCompany).not.toHaveBeenCalled();
        rerender(<Page mobileCabinetRollout automaticSyncOnly />);
        expect(await within(header).findByText('Довга пілотна назва ФОП')).toBeVisible();
        expect(screen.getByLabelText('Компанія синхронізації')).toHaveTextContent('fop');
    });

    it('offers a direct company-management action rather than an empty mobile selector', async () => {
        mock.companyCount = 0;
        mock.width = 375;
        render(<Page mobileCabinetRollout automaticSyncOnly />);
        fireEvent.click(await screen.findByRole('button', { name: 'Додати компанію' }));
        expect(mock.router.push).toHaveBeenCalledWith('/dashboard/companies');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('ignores a legacy pilot in the released cabinet before and after a company switch', async () => {
        render(<Page mobileCabinetRollout mobilePilotCompanyId="fop" />);
        expect(await screen.findByRole('button', { name: 'Меню кабінету' })).toBeVisible();
        expect(document.querySelector('[data-mobile-workspace-pilot]')).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: /Активна компанія: Довга/ }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Інша компанія/ }));
        await waitFor(() => expect(mock.switchCompany).toHaveBeenCalledWith('outside'));
        const menu = await screen.findByRole('button', { name: 'Меню кабінету' });
        expect(document.querySelector('[data-mobile-workspace-pilot]')).toBeNull();
        fireEvent.click(menu);
        const sheet = screen.getByRole('dialog', { name: 'Меню кабінету' });
        expect(within(sheet).getByRole('link', { name: 'Синхронізація' })).toBeVisible();
        expect(within(sheet).queryByRole('button', { name: 'Синхронізувати з останнього завантаження' })).not.toBeInTheDocument();
        expect(screen.queryByText('Глобальний ручний прогрес')).not.toBeInTheDocument();
        expect(mock.sync).not.toHaveBeenCalled();
    });
});

describe('register navigation semantics', () => {
    it.each(['/dashboard/archive', '/dashboard/archive/synthetic-detail'])('marks the active archive section at %s on desktop', async path => {
        mock.width = 1280;
        mock.path = path;
        render(<Page mobileCabinetRollout automaticSyncOnly showHeaderCompanyPicker={false} />);
        const nav = screen.getByRole('navigation', { name: 'Розділи кабінету' });
        expect(within(nav).getByRole('link', { name: 'Архів МД' })).toHaveAttribute('aria-current', 'page');
        expect(within(nav).getByRole('link', { name: 'Дашборд' })).not.toHaveAttribute('aria-current');
        expect(within(nav).queryByRole('link', { name: 'Адмін' })).not.toBeInTheDocument();
        expect(screen.queryByText('Довга пілотна назва ФОП')).not.toBeInTheDocument();
        const toggle = screen.getByRole('button', { name: 'Згорнути меню' });
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(toggle);
        expect(screen.getByRole('button', { name: 'Розгорнути меню' })).toHaveAttribute('aria-expanded', 'false');
        expect(within(nav).getByRole('link', { name: 'Архів МД' })).toHaveAttribute('href', '/dashboard/archive');
        expect(mock.logout).not.toHaveBeenCalled();
        expect(mock.sync).not.toHaveBeenCalled();
    });

    it('keeps navigation active state identical on phone and supports closing the dialog', async () => {
        mock.width = 320;
        mock.path = '/dashboard/archive/synthetic-detail';
        render(<Page mobileCabinetRollout automaticSyncOnly showHeaderCompanyPicker={false} />);
        const trigger = await screen.findByRole('button', { name: 'Меню кабінету' });
        fireEvent.click(trigger);
        const nav = screen.getByRole('navigation', { name: 'Розділи кабінету' });
        expect(within(nav).getByRole('link', { name: 'Архів МД' })).toHaveAttribute('aria-current', 'page');
        expect(within(nav).getByRole('link', { name: 'Дашборд' })).not.toHaveAttribute('aria-current');
        fireEvent.click(within(nav).getByRole('link', { name: 'Архів МД' }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(mock.sync).not.toHaveBeenCalled();
    });
});

it('mounts one account driver across normal cabinet navigation, never on admin, demo or legacy layouts', async () => {
    const layout=(profile=fop,onlineOnlySync=true,automaticSyncOnly=true)=><DashboardLayoutClient userProfile={profile}
        mobileCabinetRollout automaticSyncOnly={automaticSyncOnly} onlineOnlySync={onlineOnlySync} showHeaderCompanyPicker={false}><SyncScope/></DashboardLayoutClient>;
    mock.path='/dashboard/archive';
    const {rerender}=render(layout());
    expect(screen.getAllByTestId('account-driver')).toHaveLength(1);
    expect(mock.driverMount).toHaveBeenCalledTimes(1);
    mock.path='/dashboard/sync';
    await act(async()=>rerender(layout()));
    mock.path='/dashboard/settings';
    await act(async()=>rerender(layout()));
    expect(mock.driverMount).toHaveBeenCalledTimes(1);
    mock.path='/dashboard/admin/backups';
    await act(async()=>rerender(layout()));
    expect(screen.queryByTestId('account-driver')).toBeNull();
    expect(mock.driverUnmount).toHaveBeenCalledTimes(1);
    mock.path='/dashboard/archive';
    await act(async()=>rerender(layout({...fop,email:'test@gmail.com'})));
    expect(screen.queryByTestId('account-driver')).toBeNull();
    await act(async()=>rerender(layout(fop,false,true)));
    expect(screen.queryByTestId('account-driver')).toBeNull();
});
