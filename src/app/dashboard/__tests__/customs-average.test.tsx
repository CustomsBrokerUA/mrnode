import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DashboardPageClient from '../page-client';
import { getDashboardAnalytics } from '@/actions/analytics';

vi.mock('@/actions/analytics', () => ({ getDashboardAnalytics: vi.fn() }));
vi.mock('@/components/company-filter', () => ({ default: ({ onFilterChange }: { onFilterChange: (ids: string[]) => void }) => <>
    <button onClick={() => onFilterChange(['company-a', 'company-b'])}>Дві тестові компанії</button>
    <button onClick={() => onFilterChange(['company-a'])}>Одна тестова компанія</button>
</> }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('shows the existing mean only in the customs value card, preserving both totals', () => {
    render(<DashboardPageClient analytics={{
        total: 4,
        totalCustomsValue: 12000,
        totalInvoiceValueUah: 20000,
        avgCustomsValue: 3000,
        customsAveragePilot: true,
    }} />);

    const customsCard = screen.getByText('Митна вартість', { exact: true }).parentElement!;
    expect(within(customsCard).getByText(/^12\s000 грн$/)).toBeVisible();
    expect(within(customsCard).getByText(/Середня митна вартість на МД: 3\s000 грн/)).toBeVisible();

    const invoiceCard = screen.getByText('Фактурна вартість (UAH)').parentElement!;
    expect(within(invoiceCard).getByText(/^20\s000$/)).toBeVisible();
    expect(within(invoiceCard).queryByText(/Середн/)).not.toBeInTheDocument();
});

it('does not show an average when there are no declarations', () => {
    render(<DashboardPageClient analytics={{ total: 0, totalCustomsValue: 0, avgCustomsValue: 0, customsAveragePilot: true }} />);
    expect(screen.queryByText(/Середня митна вартість на МД/)).not.toBeInTheDocument();
});

it('preserves the legacy card outside the pilot', () => {
    render(<DashboardPageClient analytics={{
        total: 4, totalCustomsValue: 12000, totalInvoiceValueUah: 20000,
        avgCustomsValue: 3000, customsAveragePilot: false,
    }} />);
    expect(screen.queryByText(/Середня митна вартість на МД/)).not.toBeInTheDocument();
    expect(screen.getByText(/Середній чек: 3\s000 грн/)).toBeVisible();
});

it('labels a recent chart separately from all-time totals and calls goods line items on pilot', () => {
    render(<DashboardPageClient analytics={{
        total: 4, totalItems: 7, trendScope: 'recent30', trendCadence: 'day', trends: [],
    }} />);
    expect(screen.getByText('Графік за останні 30 днів. Підсумки за весь період.')).toBeVisible();
    expect(screen.getByText('Товарні позиції')).toBeVisible();
    expect(screen.getByText('Кількість товарних позицій у МД')).toBeVisible();
    expect(screen.getByRole('button', { name: '365 днів' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true');
});

it('sends one request per preset change and ignores a superseded response', async () => {
    const get = vi.mocked(getDashboardAnalytics);
    const resolvers = new Map<string, (value: { total: number; trendScope: 'selected' }) => void>();
    get.mockImplementation(({ preset } = {}) => new Promise(resolve => {
        if (preset) resolvers.set(preset, resolve);
    }));
    render(<DashboardPageClient analytics={{ total: 4, trendScope: 'recent30' }} />);

    fireEvent.click(screen.getByRole('button', { name: '7 днів' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ preset: '7d' }));
    fireEvent.click(screen.getByRole('button', { name: '30 днів' }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect(get).toHaveBeenLastCalledWith(expect.objectContaining({ preset: '30d' }));

    await act(async () => resolvers.get('30d')!({ total: 30, trendScope: 'selected' }));
    await act(async () => resolvers.get('7d')!({ total: 7, trendScope: 'selected' }));
    expect(screen.getByRole('heading', { name: /^30$/ })).toBeVisible();
    expect(screen.queryByRole('heading', { name: /^7$/ })).not.toBeInTheDocument();
});

it('controls legacy dashboard lists independently and updates them from storage', () => {
    localStorage.setItem('dashboardSettings', JSON.stringify({ topCustomsOffices: false, topDeclarationTypes: true }));
    try {
        render(<DashboardPageClient analytics={{
            total: 1,
            topCustomsOffices: [{ office: 'Тестова митниця', count: 1, totalValue: 100 }],
            topDeclarationTypes: [{ type: 'ІМ 40 ДЕ', count: 1, totalValue: 100 }],
        }} />);
        expect(screen.queryByText('Топ митниць')).not.toBeInTheDocument();
        expect(screen.getByText('Типи декларацій')).toBeVisible();
        act(() => {
            localStorage.setItem('dashboardSettings', JSON.stringify({ topCustomsOffices: true, topDeclarationTypes: false }));
            window.dispatchEvent(new Event('dashboardSettingsUpdated'));
        });
        expect(screen.getByText('Топ митниць')).toBeVisible();
        expect(screen.queryByText('Типи декларацій')).not.toBeInTheDocument();
    } finally {
        localStorage.removeItem('dashboardSettings');
    }
});

it('hides the previous company totals if the new selection has lost access and allows another choice', async () => {
    const get = vi.mocked(getDashboardAnalytics);
    let deny!: (value: null) => void;
    get.mockImplementationOnce(() => new Promise(resolve => { deny = resolve; }));
    render(<DashboardPageClient analytics={{ total: 42 }} />);
    expect(screen.getByRole('heading', { name: /^42$/ })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Дві тестові компанії' }));
    await waitFor(() => expect(get).toHaveBeenCalledWith(expect.objectContaining({ companyIds: ['company-a', 'company-b'] })));
    expect(screen.queryByRole('heading', { name: /^42$/ })).not.toBeInTheDocument();
    await act(async () => deny(null));
    expect(screen.getByRole('alert')).toHaveTextContent('для всіх вибраних компаній');
    expect(screen.queryByRole('heading', { name: /^42$/ })).not.toBeInTheDocument();
    get.mockResolvedValueOnce({ total: 23 } as Awaited<ReturnType<typeof getDashboardAnalytics>>);
    fireEvent.click(screen.getByRole('button', { name: 'Одна тестова компанія' }));
    expect(await screen.findByRole('heading', { name: /^23$/ })).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
