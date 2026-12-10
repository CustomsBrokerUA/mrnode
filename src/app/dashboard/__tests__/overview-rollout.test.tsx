import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PilotOverview from '../overview/pilot-overview';

const actions = vi.hoisted(() => ({
    getPilotOverview: vi.fn(),
    getPilotOverviewDeclarations: vi.fn(),
    getPilotOverviewPayments: vi.fn(),
}));
vi.mock('@/actions/pilot-overview', () => actions);
vi.mock('@/components/company-filter', () => ({
    default: ({ onFilterChange }: { onFilterChange: (ids: string[]) => void }) => <>
        <button onClick={() => onFilterChange(['fixture-company'])}>Активна</button>
        <button onClick={() => onFilterChange(['other-company'])}>Інша</button>
        <button onClick={() => onFilterChange(['fixture-company','other-company'])}>Всі</button>
    </>,
}));

const fixture = {
    companyId: 'fixture-company',
    companyIds: ['fixture-company'],
    companies: [{id:'fixture-company',name:'Поточна компанія'}],
    canSelectCompanies: false,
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

describe('dashboard overview controls', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        actions.getPilotOverviewDeclarations.mockResolvedValue(declarations);
        actions.getPilotOverviewPayments.mockResolvedValue({ ok: true, values: [], days: [], scanned: 0, incomplete: 0 });
    });

    it('does not offer a way to switch to the old dashboard', () => {
        render(<PilotOverview snapshot={fixture} />);
        expect(screen.getByRole('heading', { name: 'Огляд і звіти' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Попередній дашборд' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Весь архів' })).toBeInTheDocument();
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
                0, 'fixture-company', ['fixture-company'],
            );
            expect(screen.getByRole('link', { name: 'Деталі' }).getAttribute('href')).toBe('/dashboard/archive/boundary');
        } finally {
            if (original) Object.defineProperty(proto, 'showModal', original);
            else Reflect.deleteProperty(proto, 'showModal');
        }
    });

    it('loads the non-active or combined scope without changing the active-company identifier', async () => {
        const other = {id:'other-company',name:'Інша компанія'};
        actions.getPilotOverview
            .mockResolvedValueOnce({...fixture, companyIds:[other.id], companies:[other]})
            .mockResolvedValueOnce({...fixture, companyIds:[fixture.companyId,other.id], companies:[...fixture.companies,other]});
        render(<PilotOverview snapshot={{...fixture,canSelectCompanies:true}} />);
        fireEvent.click(screen.getByRole('button',{name:'Інша'}));
        expect(screen.queryByText(/Компанії в огляді: Поточна компанія/)).not.toBeInTheDocument();
        await screen.findByText('Компанії в огляді: Інша компанія.');
        expect(actions.getPilotOverview).toHaveBeenLastCalledWith([other.id],fixture.companyId);
        fireEvent.click(screen.getByRole('button',{name:'Всі'}));
        await screen.findByText('Компанії в огляді: Поточна компанія, Інша компанія.');
        fireEvent.click(screen.getByRole('button',{name:'Порахувати платежі'}));
        await waitFor(() => expect(actions.getPilotOverviewPayments).toHaveBeenLastCalledWith(
            {from:'2026-01-31',to:'2026-02-28'},fixture.companyId,[fixture.companyId,other.id],
        ));
    });

    it('does not show stale or active data when the requested companies are unavailable', async () => {
        actions.getPilotOverview.mockResolvedValue(null);
        render(<PilotOverview snapshot={{...fixture,canSelectCompanies:true}} />);
        fireEvent.click(screen.getByRole('button',{name:'Інша'}));
        expect(await screen.findByRole('alert')).toHaveTextContent('Не вдалося відкрити огляд');
        expect(screen.queryByRole('region',{name:'Графік оформлень'})).not.toBeInTheDocument();
        expect(screen.queryByText(/Компанії в огляді/)).not.toBeInTheDocument();
    });

    it('loads financial reconciliation for the same company and selected period', async () => {
        render(<PilotOverview snapshot={fixture} />);
        fireEvent.click(screen.getByRole('button', { name: 'Порахувати платежі' }));
        await waitFor(() => expect(actions.getPilotOverviewPayments).toHaveBeenCalledWith(
            { from: '2026-01-31', to: '2026-02-28' }, 'fixture-company', ['fixture-company'],
        ));
        expect(screen.getByRole('heading', { name: /митні платежі/i })).toBeInTheDocument();
    });
});
