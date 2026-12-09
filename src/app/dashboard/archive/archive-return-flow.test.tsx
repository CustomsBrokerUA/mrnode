import React, { useRef, useState, type ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { sampleMrn, sampleXml } from '@/lib/declaration-pdf/fixture.testdata';
import Archive from './page-client';
import Details from './[id]/page-client';

const mocks = vi.hoisted(() => ({
    page: vi.fn(),
    companies: vi.fn(),
    suggestions: vi.fn(async () => ['ІМ 40 АА']),
    navigate: vi.fn<(href: string) => void>(),
    back: vi.fn<() => void>(),
    download: vi.fn(),
}));

type LinkProps = Omit<ComponentProps<'a'>, 'href'> & {
    href: string; prefetch?: boolean; onNavigate?: () => void;
};
vi.mock('next/link', () => ({
    default: ({ href, children, onNavigate, prefetch: _prefetch, ...props }: LinkProps) => (
        <a href={href} {...props} onClick={event => {
            event.preventDefault();
            onNavigate?.();
            mocks.navigate(href);
        }}>{children}</a>
    ),
}));
vi.mock('next/navigation', () => ({
    useRouter: () => ({ back: mocks.back, push: mocks.navigate }),
    usePathname: () => window.location.pathname,
}));
vi.mock('@/actions/declarations', () => ({
    getDeclarationsPaginated: mocks.page,
    getArchiveStatistics: vi.fn(),
    getArchiveAutocompleteSuggestions: mocks.suggestions,
    deleteDeclaration: vi.fn(), deleteDeclarationsByIds: vi.fn(), deleteDeclarationsByPeriod: vi.fn(),
}));
vi.mock('@/actions/company-settings', () => ({
    getArchiveStatsSettings: vi.fn(async () => ({ success: false })),
    updateArchiveStatsSettings: vi.fn(),
}));
vi.mock('@/actions/companies', () => ({
    getUserCompanies: mocks.companies,
}));
vi.mock('@/components/background-sync-indicator', () => ({ BACKGROUND_SYNC_UPDATED_EVENT: 'fixture-sync' }));
vi.mock('@/components/declaration-comments', () => ({ default: () => null }));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: vi.fn(async () => 40) }));

const archivePath = '/dashboard/archive';
const record = {
    id: 'fixture', customsId: null, mrn: sampleMrn, status: 'CLEARED', xmlData: sampleXml,
    date: new Date('2026-12-07T00:00:00Z'), updatedAt: new Date('2026-12-07T00:00:00Z'),
    summary: null, companyId: 'fixture-company',
};

function Flow() {
    const [details, setDetails] = useState(false);
    const priorEntry = useRef<unknown>(null);
    mocks.navigate.mockImplementation(href => {
        priorEntry.current = history.state;
        history.pushState({}, '', href);
        setDetails(true);
    });
    mocks.back.mockImplementation(() => {
        history.replaceState(priorEntry.current, '', archivePath);
        setDetails(false);
    });
    return <main>{details
        ? <Details declaration={record} formPilot pdfPilot />
        : <Archive declarations={[record]} total={45} totalPages={3} activeCompanyId="fixture-company"
            archiveFormPilot archiveReturnUserId="fixture-owner" />}
    </main>;
}

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    history.replaceState({}, '', '/');
    localStorage.clear();
});

it('restores the filtered mobile archive after a PDF download, while a new search still starts on page 1', async () => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: true, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    mocks.page.mockResolvedValue({ declarations: [record], total: 45, totalPages: 3 });
    mocks.companies.mockResolvedValue({
        success: true, companies: [{ id: 'fixture-company', edrpou: '00000000', name: 'Демо' }],
    });

    vi.stubGlobal('URL', class extends URL {
        static createObjectURL = vi.fn(() => 'blob:fixture-download');
        static revokeObjectURL = vi.fn();
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        mocks.download(this.download);
    });
    const filename = `MRNode-${sampleMrn}.pdf`;
    const fetchPdf = vi.fn(async () => new Response('%PDF-1.4', {
        headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${filename}"` },
    }));
    vi.stubGlobal('fetch', fetchPdf);

    render(<Flow />);
    const viewport = screen.getByRole('main');
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => { viewport.scrollTop = top ?? 0; });
    Object.defineProperty(viewport, 'scrollTo', { value: scrollTo });
    const search = () => screen.getByRole('textbox', { name: 'Пошук декларацій' });
    const query = { dateFrom: '2026-12-01', dateTo: '2026-12-08', declarationType: 'ІМ 40 АА', searchTerm: '00UA' };

    fireEvent.change(search(), { target: { value: query.searchTerm } });
    fireEvent.click(screen.getByRole('button', { name: /^Фільтри/ }));
    const filters = within(screen.getByRole('dialog'));
    fireEvent.change(filters.getByLabelText('Дата від'), { target: { value: query.dateFrom } });
    fireEvent.change(filters.getByLabelText('Дата до'), { target: { value: query.dateTo } });
    fireEvent.click(filters.getByRole('button', { name: 'Тип МД Усі' }));
    fireEvent.click(await filters.findByRole('button', { name: query.declarationType }));
    fireEvent.click(filters.getByRole('button', { name: 'Готово' }));

    const listQuery = (page: number, value = query) => expect(mocks.page).toHaveBeenLastCalledWith(
        page, 20, expect.objectContaining(value), null, 'asc', 'list61', ['fixture-company'],
    );
    await waitFor(() => listQuery(1));
    fireEvent.click(screen.getByRole('button', { name: 'Наступна сторінка' }));
    await waitFor(() => listQuery(2));
    viewport.scrollTop = 285;
    fireEvent.click(screen.getAllByRole('link', { name: 'Деталі' }).at(-1)!);
    expect(location.pathname).toBe(`${archivePath}/fixture`);
    expect(await screen.findByRole('heading', { name: 'Бланк МД' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Завантажити PDF' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(filename));
    expect(fetchPdf).toHaveBeenCalledWith('/api/archive/pdf/fixture', { cache: 'no-store' });
    expect(location.pathname).toBe(`${archivePath}/fixture`);

    viewport.scrollTop = 0;
    const beforeReturn = mocks.page.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'До архіву' }));
    expect(mocks.back).toHaveBeenCalledOnce();
    expect(search()).toHaveValue(query.searchTerm);
    await waitFor(() => expect(mocks.page.mock.calls.length).toBeGreaterThan(beforeReturn));
    await waitFor(() => {
        listQuery(2);
        expect(screen.getByText('Сторінка 2 із 3')).toBeVisible();
        expect(viewport.scrollTop).toBe(285);
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 285, behavior: 'instant' });

    fireEvent.change(search(), { target: { value: 'new search' } });
    await waitFor(() => listQuery(1, { ...query, searchTerm: 'new search' }));
}, 15000);

it('keeps the mobile archive filters and scopes suggestions to the selected companies', async () => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: true, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const companyIds = ['fixture-company', 'fixture-client'];
    mocks.companies.mockResolvedValue({
        success: true, companies: [
            { id: companyIds[0], edrpou: '00000000', name: 'Демо' },
            { id: companyIds[1], edrpou: '00000001', name: 'Клієнт' },
        ],
    });
    mocks.page.mockResolvedValue({ declarations: [record], total: 45, totalPages: 3 });

    render(<main><Archive declarations={[record]} total={45} totalPages={3}
        activeCompanyId={companyIds[0]} archiveFormPilot archiveReturnUserId="fixture-owner" /></main>);
    fireEvent.click(await screen.findByRole('button', { name: /^Фільтр компаній:/ }));
    const companies = within(screen.getByRole('dialog', { name: 'Фільтр компаній' }));
    fireEvent.click(companies.getByRole('button', { name: 'Всі', exact: true }));
    fireEvent.click(companies.getByRole('button', { name: 'Закрити вибір компаній' }));

    fireEvent.click(screen.getByRole('button', { name: /^Фільтри/ }));
    const dialog = within(screen.getByRole('dialog', { name: 'Фільтри архіву' }));
    expect(dialog.queryByText('Валюта')).not.toBeInTheDocument();
    expect(dialog.getByRole('button', { name: 'Митниця Усі' })).toBeVisible();
    fireEvent.change(dialog.getByLabelText('Дата від'), { target: { value: '2026-12-01' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Тип МД Усі' }));
    fireEvent.click(await dialog.findByRole('button', { name: 'ІМ 40 АА' }));
    expect(mocks.suggestions).toHaveBeenLastCalledWith('declarationType', '',
        expect.objectContaining({ dateFrom: '2026-12-01' }), companyIds, expect.any(Number), true);
    fireEvent.click(dialog.getByRole('button', { name: 'Готово' }));
    await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith(1, 20,
        expect.objectContaining({ dateFrom: '2026-12-01', declarationType: 'ІМ 40 АА', currency: 'all' }),
        null, 'asc', 'list61', companyIds));
}, 15000);
