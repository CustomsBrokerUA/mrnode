import type { ReactElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardPage from '../page';
import PilotOverview from '../overview/pilot-overview';

const actions = vi.hoisted(() => ({
    getPilotOverview: vi.fn(),
    getPilotOverviewDeclarations: vi.fn(),
    getPilotOverviewPayments: vi.fn(),
}));
vi.mock('@/actions/pilot-overview', () => actions);
vi.mock('@/actions/analytics', () => ({ getDashboardAnalytics: async () => ({}) }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'fixture-user', activeCompanyId: 'fixture-company' } }) }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormPilotContext: async () => null }));
vi.mock('../page-client', () => ({ default: () => <h1>Класичний дашборд</h1> }));

const fixture = {
    companyId: 'fixture-company',
    today: '2026-02-28',
    firstDay: '2026-01-31',
    verified: ['2026-01-31'],
    lastCheckedAt: null,
    days: [{ day: '2026-01-31', count: 1, imports: 1, exports: 0, customs: 1, invoice: 1, customsKnown: 1 }],
};
const declarations = {
    rows: [{ id: 'boundary', number: 'TEST-MRN', day: '2026-01-31', type: null, customs: null }],
    total: 1, pageSize: 12,
};

// Resolve the actual async page content before mounting the client UI below Suspense.
async function renderEntry(view?: string) {
    const page = await DashboardPage({ searchParams: Promise.resolve({ view }) });
    type Child = { type: (props: { classic: boolean }) => Promise<ReactElement>; props: { classic: boolean } };
    const child = (page as ReactElement<{ children: Child }>).props.children;
    return render(await child.type(child.props));
}

describe('dashboard overview entry and controls', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        actions.getPilotOverview.mockResolvedValue(fixture);
        actions.getPilotOverviewDeclarations.mockResolvedValue(declarations);
        actions.getPilotOverviewPayments.mockResolvedValue({ ok: true, values: [], days: [], scanned: 0, incomplete: 0 });
    });

    it('renders the overview at the default dashboard entry when available', async () => {
        await renderEntry();
        expect(screen.getByRole('heading', { name: 'Огляд і звіти' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Попередній дашборд' }).getAttribute('href')).toBe('/dashboard?view=classic');
    });

    it('skips the overview read for the classic route', async () => {
        await renderEntry('classic');
        expect(screen.getByRole('heading', { name: 'Класичний дашборд' })).toBeInTheDocument();
        expect(actions.getPilotOverview).not.toHaveBeenCalled();
    });

    it('falls back to the classic dashboard when the overview is unavailable', async () => {
        actions.getPilotOverview.mockResolvedValue(null);
        await renderEntry();
        expect(screen.getByRole('heading', { name: 'Класичний дашборд' })).toBeInTheDocument();
    });

    it('opens the registration-date month drawer; the unfiltered archive remains separate', async () => {
        // JSDOM does not implement native dialog layout.
        const proto = HTMLDialogElement.prototype;
        const original = Object.getOwnPropertyDescriptor(proto, 'showModal');
        Object.defineProperty(proto, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
        try {
            render(<PilotOverview snapshot={fixture} />);
            expect(screen.getByRole('link', { name: 'Весь архів' }).getAttribute('href')).toBe('/dashboard/archive');
            fireEvent.click(screen.getByRole('button', { name: /січень 2026.*1 МД/i }));
            await screen.findByText('TEST-MRN');
            expect(actions.getPilotOverviewDeclarations).toHaveBeenCalledOnce();
            expect(actions.getPilotOverviewDeclarations).toHaveBeenCalledWith(
                expect.objectContaining({ from: '2026-01-31', to: '2026-01-31' }),
                0, 'fixture-company',
            );
            expect(screen.getByRole('link', { name: 'Деталі' }).getAttribute('href')).toBe('/dashboard/archive/boundary');
        } finally {
            if (original) Object.defineProperty(proto, 'showModal', original);
            else Reflect.deleteProperty(proto, 'showModal');
        }
    });

    it('loads financial reconciliation for the same company and selected period', async () => {
        render(<PilotOverview snapshot={fixture} />);
        fireEvent.click(screen.getByRole('button', { name: 'Порахувати платежі' }));
        await waitFor(() => expect(actions.getPilotOverviewPayments).toHaveBeenCalledWith(
            { from: '2026-01-31', to: '2026-02-28' }, 'fixture-company',
        ));
        expect(screen.getByRole('heading', { name: /митні платежі/i })).toBeInTheDocument();
    });
});
