import React from 'react';
import { render, fireEvent, screen, within, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import CompaniesPageClient from './page-client';

const { companyMocks } = vi.hoisted(() => ({ companyMocks: {
  fetch: vi.fn(),
  activate: vi.fn(),
  delete: vi.fn(),
  restore: vi.fn(),
  leave: vi.fn(),
  logs: vi.fn(),
  path: { refresh: vi.fn() },
} }));
vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/companies', useRouter: () => companyMocks.path }));
vi.mock('@/actions/companies', () => ({
  getUserCompanies: companyMocks.fetch, setActiveCompany: companyMocks.activate, deleteCompany: companyMocks.delete,
  restoreCompany: companyMocks.restore, leaveCompany: companyMocks.leave, getCompanyOperationLogs: companyMocks.logs,
}));
vi.mock('@/components/company-members-modal', () => ({
  default: ({ isOpen, companyId, currentUserRole }: { isOpen: boolean; companyId: string; currentUserRole: string }) =>
    isOpen ? <p>Тест учасників: {companyId} / {currentUserRole}</p> : null,
}));
vi.mock('@/components/company-audit-log-modal', () => ({
  default: ({ isOpen, companyId }: { isOpen: boolean; companyId: string }) => isOpen ? <p>Тест історії: {companyId}</p> : null,
}));

const name = 'Демо об’єднання з міжнародної торгівлі та митного оформлення з представництвом в Україні';
const items = [
  { id: 'fop', name, edrpou: '00000001', role: 'OWNER', isActiveCompany: true, declarationsCount: 28, syncHistoryCount: 6 },
  { id: 'other', name: 'Інша тестова компанія', edrpou: '00000002', role: 'VIEWER', isActiveCompany: false, declarationsCount: 14, syncHistoryCount: 3 },
  { id: 'gone', name: 'Видалена тестова компанія', edrpou: '00000003', role: 'OWNER', isActiveCompany: false, declarationsCount: 0, syncHistoryCount: 0, deletedAt: new Date() },
];
let phone = true;
beforeEach(() => {
  vi.clearAllMocks();
  phone = true;
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: phone, media, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal('confirm', vi.fn(() => false));
  companyMocks.fetch.mockImplementation(async (deleted: boolean) => ({
    success: true,
    companies: items.filter(company => deleted || !company.deletedAt),
  }));
  companyMocks.activate.mockResolvedValue({ success: true, companyId: 'other' });
});
afterEach(() => vi.unstubAllGlobals());
const openMore = (companyName: string) => fireEvent.click(screen.getByRole('button', { name: 'Інші дії: ' + companyName }));

describe('FOP-only mobile companies', () => {
  it('keeps full names and roles, exposes a separate add link and keeps all counts with the active-company settings', async () => {
    render(<CompaniesPageClient pilotCompanyId="fop" />);
    const heading = await screen.findByRole('heading', { name });
    expect(heading).not.toHaveClass('truncate');
    expect(screen.getByText('Переглядач без права редагування')).toBeVisible();
    expect(screen.getByRole('link', { name: /Додати компанію/ })).toHaveAttribute('href', '/dashboard/companies/new');

    fireEvent.click(screen.getByRole('button', { name: 'Відкрити компанію' }));
    const sheet = screen.getByRole('dialog', { name: 'Дані компанії' });
    expect(within(sheet).getByText('28')).toBeVisible();
    expect(within(sheet).getByText('6')).toBeVisible();
    expect(within(sheet).getByRole('link', { name: /Налаштування компанії/ })).toHaveAttribute('href', '/dashboard/settings?section=company&company=fop');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Закрити панель' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('passes company IDs and role to real modal handlers, and preserves mutation confirmation', async () => {
    render(<CompaniesPageClient pilotCompanyId="fop" />);
    await screen.findByText('Власник компанії');
    openMore(name);
    let sheet = screen.getByRole('dialog', { name: 'Дії з компанією' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Учасники' }));
    expect(screen.getByText('Тест учасників: fop / OWNER')).toBeVisible();
    openMore(name);
    sheet = screen.getByRole('dialog', { name: 'Дії з компанією' });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Історія змін' }));
    expect(screen.getByText('Тест історії: fop')).toBeVisible();
    openMore(name);
    fireEvent.click(screen.getByRole('button', { name: 'Видалити компанію' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('90 днів'));
    expect(companyMocks.delete).not.toHaveBeenCalled();

    openMore(items[1].name);
    sheet = screen.getByRole('dialog', { name: 'Дії з компанією' });
    expect(within(sheet).queryByRole('button', { name: 'Видалити компанію' })).not.toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Вийти з компанії' }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('хочете вийти'));
    expect(companyMocks.leave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Показати видалені' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Відновити компанію' }));
    expect(confirm).toHaveBeenCalledWith('Відновити цю компанію?');
    expect(companyMocks.restore).not.toHaveBeenCalled();
  });

  it('returns to the legacy layout immediately after switching to a different company', async () => {
    render(<CompaniesPageClient pilotCompanyId="fop" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Зробити активною' }));
    await waitFor(() => expect(companyMocks.activate).toHaveBeenCalledWith('other'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Інші дії:/ })).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name })).toHaveClass('truncate');
    expect(companyMocks.path.refresh).toHaveBeenCalled();
  });

  it('does not expose mobile pilot controls on desktop or for an unverified active company', async () => {
    phone = false;
    const desktop = render(<CompaniesPageClient pilotCompanyId="fop" />);
    expect(await screen.findByRole('heading', { name })).toHaveClass('truncate');
    expect(screen.queryByRole('button', { name: /^Інші дії:/ })).not.toBeInTheDocument();
    desktop.unmount();

    phone = true;
    render(<CompaniesPageClient pilotCompanyId="other" />);
    expect(await screen.findByRole('heading', { name })).toHaveClass('truncate');
    expect(screen.queryByRole('button', { name: /^Інші дії:/ })).not.toBeInTheDocument();
  });

  it('allows the optional mobile release without a pilot and keeps cards after changing the active company', async () => {
    render(<CompaniesPageClient mobileCabinetRollout />);
    expect(await screen.findByRole('heading', { name })).not.toHaveClass('truncate');
    fireEvent.click(screen.getByRole('button', { name: 'Зробити активною' }));
    await waitFor(() => expect(companyMocks.path.refresh).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Інші дії: ' + items[1].name })).toBeVisible();
  });

  it('gives the released company workspace an accessible heading, selected tab and explicitly named owner-only controls', async () => {
    phone = false;
    render(<CompaniesPageClient mobileCabinetRollout />);
    const workspace = within(await screen.findByRole('region', { name: 'Керування компаніями' }));
    expect(workspace.getByRole('heading', { name: 'Мої компанії' })).toBeVisible();
    expect(workspace.getByRole('button', { name: 'Компанії' })).toHaveAttribute('aria-pressed', 'true');
    expect(workspace.getByRole('button', { name: 'Операції' })).toHaveAttribute('aria-pressed', 'false');
    const owner = within(workspace.getByRole('article', { name }));
    const viewer = within(workspace.getByRole('article', { name: items[1].name }));
    fireEvent.click(owner.getByRole('button', { name: 'Видалити компанію: ' + name }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('90 днів'));
    expect(companyMocks.delete).not.toHaveBeenCalled();
    expect(viewer.queryByRole('button', { name: /^Видалити компанію:/ })).not.toBeInTheDocument();
  });

  it('keeps the legacy company view on desktop even when the optional mobile release is set', async () => {
    phone = false;
    render(<CompaniesPageClient mobileCabinetRollout />);
    expect(await screen.findByRole('heading', { name })).toHaveClass('truncate');
    expect(screen.queryByRole('button', { name: /^Інші дії:/ })).not.toBeInTheDocument();
  });
});

it.each([
  ['the original FOP mobile pilot', { pilotCompanyId: 'fop' }],
  ['the released mobile layout without a pilot', { mobileCabinetRollout: true }],
])('shows the owner status and settings link in %s', async (_label, props) => {
  const rows = items.map(company => company.id !== 'fop' ? company : {
    ...company,
    customsStatus: { state: 'attention', lastSuccessfulAt: '2026-12-10T04:37:00.000Z' },
  });
  companyMocks.fetch.mockResolvedValue({ success: true, companies: rows.filter(company => !company.deletedAt) });
  render(<CompaniesPageClient {...props} />);
  expect(await screen.findByText(/Не вдалося перевірити доступ/)).toBeVisible();
  expect(screen.getByText(/06:37 за Києвом/)).toHaveAttribute('datetime', '2026-12-10T04:37:00.000Z');
  fireEvent.click(screen.getByRole('button', { name: 'Відкрити компанію' }));
  const sheet = screen.getByRole('dialog', { name: 'Дані компанії' });
  expect(within(sheet).getByRole('link', { name: 'Перевірити налаштування токена' }))
    .toHaveAttribute('href', '/dashboard/settings?section=company&company=fop#customs-token');
  expect(companyMocks.fetch).toHaveBeenCalledWith(false, true);
});

it.each([
  { label: 'desktop', onPhone: false, rollout: true },
  { label: 'legacy phone fallback', onPhone: true, rollout: false },
  { label: 'released mobile layout', onPhone: true, rollout: true },
])('shows viewers how to get help, without token editing on $label', async ({ onPhone, rollout }) => {
  phone = onPhone;
  const rows = [{
    ...items[1], isActiveCompany: true, customsStatus: { state: 'not-configured', lastSuccessfulAt: null },
  }];
  companyMocks.fetch.mockResolvedValue({ success: true, companies: rows });
  render(<CompaniesPageClient mobileCabinetRollout={rollout} />);
  expect(await screen.findByText('Токен не додано')).toBeVisible();
  const freshMobile = onPhone && rollout;
  if (freshMobile) {
    fireEvent.click(screen.getByRole('button', { name: 'Відкрити компанію' }));
  } else {
    expect(screen.queryByRole('button', { name: 'Відкрити компанію' })).not.toBeInTheDocument();
  }
  const scope = freshMobile ? within(screen.getByRole('dialog', { name: 'Дані компанії' })) : screen;
  expect(scope.getByText('Зверніться до власника компанії.')).toBeVisible();
  expect(scope.queryByRole('link', { name: 'Додати токен' })).not.toBeInTheDocument();
});

it.each([
  { label: 'desktop', onPhone: false, rollout: true },
  { label: 'legacy phone fallback', onPhone: true, rollout: false },
])('shows an active owner their token settings and last successful check on $label', async ({ onPhone, rollout }) => {
  phone = onPhone;
  const rows = [{
    ...items[0], customsStatus: { state: 'attention', lastSuccessfulAt: '2026-12-10T04:37:00.000Z' },
  }];
  companyMocks.fetch.mockResolvedValue({ success: true, companies: rows });
  render(<CompaniesPageClient mobileCabinetRollout={rollout} />);
  expect(await screen.findByText(/Не вдалося перевірити доступ/)).toBeVisible();
  expect(screen.getByText(/06:37 за Києвом/)).toHaveAttribute('datetime', '2026-12-10T04:37:00.000Z');
  expect(screen.getByRole('link', { name: 'Перевірити налаштування токена' }))
    .toHaveAttribute('href', '/dashboard/settings?section=company&company=fop#customs-token');
  expect(companyMocks.fetch).toHaveBeenCalledWith(false, true);
});
