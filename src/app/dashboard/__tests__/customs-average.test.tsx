import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import DashboardPageClient from '../page-client';

vi.mock('@/actions/analytics', () => ({ getDashboardAnalytics: vi.fn() }));
vi.mock('@/components/company-filter', () => ({ default: () => null }));

afterEach(cleanup);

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
