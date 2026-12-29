import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PilotOverview from '../overview/pilot-overview';
import css from '../overview/overview.module.css';
import { AccountSecurityCard } from '@/components/settings/account-security-card';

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
        <button onClick={() => onFilterChange([])}>Скинути</button>
    </>,
}));

const fixture = {
    contextId: 'fixture-account',
    hasMultipleCompanies: false,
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

    it('shows separate archive-wide read-only guidance and links for any single selected company', async () => {
        const completionNotice={missingDetail:2,storedDetail:4,uncertain:1};
        actions.getPilotOverview.mockImplementation(async (companyIds) => ({...fixture,companyIds,completionNotice}));
        render(<PilotOverview snapshot={{...fixture,canSelectCompanies:true,completionNotice}} />);
        expect(screen.getByText(/за всю історію вибраних компаній/)).toBeVisible();
        expect(screen.getByText(/Немає завантажених деталей: 2/)).toBeVisible();
        expect(screen.getByText(/Деталі збережено, але дата оформлення.*4/)).toBeVisible();
        expect(screen.getByText(/Не вдалося однозначно визначити.*1/)).toBeVisible();
        expect(screen.getByText(/не змінює дати й суми/)).toBeVisible();
        expect(screen.getByRole('link',{name:'Синхронізація цієї компанії'})).toHaveAttribute('href','/dashboard/sync?company=fixture-company');
        fireEvent.click(screen.getByRole('button',{name:'Інша'}));
        expect(await screen.findByRole('link',{name:'Синхронізація цієї компанії'})).toHaveAttribute('href','/dashboard/sync?company=other-company');
        fireEvent.click(screen.getByRole('button',{name:'Всі'}));
        await screen.findByText(/за всю історію вибраних компаній/);
        expect(screen.queryByRole('link',{name:'Синхронізація цієї компанії'})).not.toBeInTheDocument();
    });

    it('asks for a selection before loading data and clears all visible data on reset', async () => {
        actions.getPilotOverview.mockResolvedValue({...fixture, canSelectCompanies:true});
        render(<PilotOverview snapshot={{...fixture, canSelectCompanies:true, hasMultipleCompanies:true,
            companyIds:[], companies:[], days:[], firstDay:null, verified:[]}} />);
        expect(screen.getByText(/Оберіть компанії, щоб переглянути звіт/)).toBeVisible();
        expect(actions.getPilotOverview).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button',{name:'Активна'}));
        await screen.findByRole('link',{name:'Весь архів'});
        fireEvent.click(screen.getByRole('button',{name:'Скинути'}));
        expect(screen.queryByRole('link',{name:'Весь архів'})).not.toBeInTheDocument();
        expect(actions.getPilotOverview).toHaveBeenCalledOnce();
        expect(screen.getByText(/Оберіть компанії, щоб переглянути звіт/)).toBeVisible();
    });
    it('does not offer a way to switch to the old dashboard', () => {
        render(<PilotOverview snapshot={fixture} />);
        expect(screen.getByRole('heading', { name: 'Огляд і звіти' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Попередній дашборд' })).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Весь архів' })).toBeInTheDocument();
    });

    it.each([false,true])('uses the chart month for drill-down and keeps the archive separate (completion dates: %s)', async (completionDates) => {
        // JSDOM does not implement native dialog layout.
        const proto = HTMLDialogElement.prototype;
        const original = Object.getOwnPropertyDescriptor(proto, 'showModal');
        Object.defineProperty(proto, 'showModal', { configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', ''); } });
        try {
            render(<PilotOverview snapshot={{...fixture,completionDates,undatedCompleted:2,verified:completionDates?[]:fixture.verified}} />);
            if (completionDates) {
                expect(screen.getByText(/день завершення митного оформлення/)).toBeVisible();
                expect(screen.getByText(/без підтвердженої дати оформлення: 2/)).toBeVisible();
                expect(screen.queryByText(/дата реєстрації МД/)).not.toBeInTheDocument();
                expect(screen.getByText(/не підтверджує повноту даних/)).toBeVisible();
            }
            expect(screen.getByRole('link', { name: 'Весь архів' }).getAttribute('href')).toBe('/dashboard/archive');
            fireEvent.click(screen.getByRole('button', { name: /січень 2026.*1 МД/i }));
            await screen.findByText('TEST-MRN');
            expect(actions.getPilotOverviewDeclarations).toHaveBeenCalledOnce();
            expect(actions.getPilotOverviewDeclarations).toHaveBeenCalledWith(
                expect.objectContaining({ from: '2026-01-31', to: '2026-01-31' }),
                0, fixture.contextId, ['fixture-company'],
            );
            expect(screen.getByRole('link', { name: 'Деталі' }).getAttribute('href')).toBe('/dashboard/archive/boundary');
        } finally {
            if (original) Object.defineProperty(proto, 'showModal', original);
            else Reflect.deleteProperty(proto, 'showModal');
        }
    });

    it('shows observed completion data without striating whole months or implying missing months are zero', () => {
        const jan={...fixture.days[0],day:'2026-01-01'};
        const mar={...jan,day:'2026-03-08'};
        render(<PilotOverview snapshot={{...fixture,completionDates:true,today:mar.day,firstDay:jan.day,days:[jan,mar],verified:[]}} />);
        expect(screen.getByText(/Повноту даних за цією датою не підтверджено/)).toBeVisible();
        const whole=screen.getByRole('button',{name:/січень 2026.*1 МД.*повноту даних не підтверджено/i});
        expect(whole).not.toHaveClass(css.partial);
        expect(whole).not.toHaveClass(css.unverified);
        const empty=screen.getByRole('button',{name:/лютий 2026.*недостатньо даних/i});
        expect(empty).toHaveClass(css.gap);
        expect(empty).not.toHaveAccessibleName(/0 МД/);
        expect(screen.getByRole('button',{name:/березень 2026.*1 МД.*повноту даних не підтверджено.*показано частину місяця/i})).toHaveClass(css.partial);
        expect(screen.getByText('Частина місяця')).toBeVisible();
        fireEvent.click(screen.getByRole('button',{name:'7 днів'}));
        expect(screen.queryByText('Частина місяця')).not.toBeInTheDocument();
        expect(screen.getByText(/Повноту даних за цією датою не підтверджено/)).toBeVisible();
    });

    it('uses whole-number count ticks and a non-quantitative missing-data marker', () => {
        const one = {...fixture.days[0], day:'2026-02-22'};
        const {container} = render(<PilotOverview snapshot={{...fixture,firstDay:one.day,days:[one],verified:['2026-02-23']}} />);
        fireEvent.click(screen.getByRole('button',{name:'7 днів'}));
        const ticks = [...container.querySelectorAll('.'+css.axis+' span')].map(x=>Number(x.textContent));
        expect(ticks).toHaveLength(5);
        expect(ticks.every(Number.isInteger)).toBe(true);
        expect(ticks[4]).toBe(0);
        expect(ticks[0]).toBeGreaterThan(1);
        const gap = screen.getByRole('button',{name:/24 лют.*недостатньо даних/i});
        const zero = screen.getByRole('button',{name:/23 лют.*0 МД/i});
        const value = screen.getByRole('button',{name:/22 лют.*1 МД/i});
        expect(gap.querySelector('[data-chart-state="missing"]')).toBeInTheDocument();
        expect(gap.querySelector('[data-chart-state="value"]')).not.toBeInTheDocument();
        expect(zero.querySelector('[data-chart-state="zero"]')).toBeInTheDocument();
        expect(value.querySelector('[data-chart-state="value"]')).toHaveStyle({height: (100/ticks[0])+'%'});
    });

    it('retains distinct styling for unchecked registration dates and confirmed zeros', () => {
        const entry={...fixture.days[0],day:'2026-02-22'};
        render(<PilotOverview snapshot={{...fixture,firstDay:entry.day,days:[entry],verified:['2026-02-23']}} />);
        fireEvent.click(screen.getByRole('button',{name:'7 днів'}));
        expect(screen.getByRole('button',{name:/22 лют.*1 МД.*повноту даних не підтверджено/i})).toHaveClass(css.unverified);
        const zero=screen.getByRole('button',{name:/23 лют.*0 МД/i});
        expect(zero).not.toHaveClass(css.gap);
        expect(zero).not.toHaveClass(css.unverified);
        expect(screen.getByText('Дані не повністю звірено')).toBeVisible();
    });

    it('loads the non-active or combined scope without changing the active-company identifier', async () => {
        const other = {id:'other-company',name:'Інша компанія'};
        actions.getPilotOverview
            .mockResolvedValueOnce({...fixture, canSelectCompanies:true, companyIds:[other.id], companies:[other]})
            .mockResolvedValueOnce({...fixture, canSelectCompanies:true, companyIds:[fixture.companyIds[0],other.id], companies:[...fixture.companies,other]});
        render(<PilotOverview snapshot={{...fixture,canSelectCompanies:true}} />);
        fireEvent.click(screen.getByRole('button',{name:'Інша'}));
        expect(screen.queryByText(/Компанії в огляді: Поточна компанія/)).not.toBeInTheDocument();
        await screen.findByText('Компанії в огляді: Інша компанія.');
        expect(actions.getPilotOverview).toHaveBeenLastCalledWith([other.id],fixture.contextId);
        expect(screen.getByRole('link', {name:'Весь архів'})).toHaveAttribute('href','/dashboard/archive?company=other-company');
        fireEvent.click(screen.getByRole('button',{name:'Всі'}));
        await screen.findByText('Компанії в огляді: Поточна компанія, Інша компанія.');
        expect(screen.getByRole('link', {name:'Весь архів'})).toHaveAttribute('href','/dashboard/archive?company=fixture-company&company=other-company');
        fireEvent.click(screen.getByRole('button',{name:'Порахувати платежі'}));
        await waitFor(() => expect(actions.getPilotOverviewPayments).toHaveBeenLastCalledWith(
            {from:'2026-01-31',to:'2026-02-28'},fixture.contextId,[fixture.companyIds[0],other.id],
        ));
    });

    it('keeps eligible account advice above active, non-active and combined views and honors dismissal', async () => {
        const other = {id:'other-company',name:'Інша компанія'};
        actions.getPilotOverview
            .mockResolvedValueOnce({...fixture, canSelectCompanies:true, companyIds:[other.id], companies:[other]})
            .mockResolvedValueOnce({...fixture, canSelectCompanies:true, companyIds:[fixture.companyIds[0],other.id], companies:[...fixture.companies,other]})
            .mockResolvedValueOnce(fixture);
        const dismissalKey = 'a'.repeat(64);
        window.localStorage.removeItem('mrnode:account-security-card:' + dismissalKey);
        render(<>
            <AccountSecurityCard suggestion="google" dismissalKey={dismissalKey}/>
            <PilotOverview snapshot={{...fixture,canSelectCompanies:true}} />
        </>);
        const card = await screen.findByRole('complementary', { name:'Додатковий спосіб входу до MRNode' });
        const heading = screen.getByRole('heading', { name:'Огляд і звіти' });
        expect(card.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
        expect(screen.getByText('Компанії в огляді: Поточна компанія.')).toBeVisible();
        fireEvent.click(screen.getByRole('button',{name:'Інша'}));
        await screen.findByText('Компанії в огляді: Інша компанія.');
        expect(screen.getByRole('complementary')).toBe(card);
        fireEvent.click(screen.getByRole('button',{name:'Всі'}));
        await screen.findByText('Компанії в огляді: Поточна компанія, Інша компанія.');
        expect(screen.getByRole('complementary')).toBe(card);
        fireEvent.click(screen.getByRole('button',{name:'Більше не показувати цю пораду'}));
        fireEvent.click(screen.getByRole('button',{name:'Активна'}));
        await screen.findByText('Компанії в огляді: Поточна компанія.');
        expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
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
            { from: '2026-01-31', to: '2026-02-28' }, fixture.contextId, ['fixture-company'],
        ));
        expect(screen.getByRole('heading', { name: /митні платежі/i })).toBeInTheDocument();
    });
});
