import React, { useRef, useState, type ComponentProps } from 'react';
import { cleanup, fireEvent, render, screen, waitFor as waitForAssertion, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { sampleMrn, sampleXml } from '@/lib/declaration-pdf/fixture.testdata';
import Archive from './page-client';
import Details from './[id]/page-client';

// Page requests are debounced; let React settle under the full CI worker load.
const waitFor = <T,>(verify: () => T) => waitForAssertion(verify, { timeout: 4500 });

const mocks = vi.hoisted(() => ({
    page: vi.fn(),
    companies: vi.fn(),
    suggestions: vi.fn(async () => ['ІМ 40 АА']),
    navigate: vi.fn<(href: string) => void>(),
    back: vi.fn<() => void>(),
    download: vi.fn(),
    excelPreference: vi.fn(),
    deletePeriod: vi.fn(),
    deleteOne: vi.fn(),
    deleteRows: vi.fn(),
    refresh: vi.fn(),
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
    useRouter: () => ({ back: mocks.back, push: mocks.navigate, refresh: mocks.refresh }),
    usePathname: () => window.location.pathname,
}));
vi.mock('@/actions/declarations', () => ({
    getDeclarationsPaginated: mocks.page,
    getArchiveStatistics: vi.fn(),
    getArchiveAutocompleteSuggestions: mocks.suggestions,
    deleteDeclaration: mocks.deleteOne, deleteDeclarationsByIds: mocks.deleteRows, deleteDeclarationsByPeriod: mocks.deletePeriod,
}));
vi.mock('@/actions/excel-preferences', () => ({ getExcelPreference: mocks.excelPreference }));
vi.mock('@/actions/archive-card-preferences', () => ({
    getArchiveCardPreference: vi.fn(async () => ({ ok: false })),
    saveArchiveCardPreference: vi.fn(),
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

function Flow({ linked = false }: { linked?: boolean } = {}) {
    const [details, setDetails] = useState(false);
    const priorEntry = useRef<unknown>(null);
    const priorUrl = useRef(archivePath);
    mocks.navigate.mockImplementation(href => {
        priorEntry.current = history.state;
        priorUrl.current = location.pathname + location.search;
        history.pushState({}, '', href);
        setDetails(true);
    });
    mocks.back.mockImplementation(() => {
        history.replaceState(priorEntry.current, '', priorUrl.current);
        setDetails(false);
    });
    return <main>{details
        ? <Details declaration={record} formPilot pdfPilot />
        : <Archive declarations={[record]} total={45} totalPages={3} activeCompanyId="fixture-company"
            archiveFormPilot archiveReturnUserId="fixture-owner" archiveFormRollout={linked}
            initialCompanyIds={linked ? ['fixture-company'] : undefined} />}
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

it.each(['active', 'all', 'all-preview', 'changed'] as const)('handles mobile archive return after PDF (%s)', async mode => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: true, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    mocks.page.mockResolvedValue({ declarations: [record], total: 45, totalPages: 3 });
    const active = { id: 'fixture-company', edrpou: '00000000', name: 'Демо' };
    const other = { id: 'fixture-client', edrpou: '00000001', name: 'Клієнт' };
    const companyIds = mode === 'active' ? [active.id] : [active.id, other.id];
    mocks.companies.mockResolvedValue({ success: true, companies: mode === 'active' ? [active] : [active, other] });
    if (mode !== 'active') localStorage.setItem('companyFilter', JSON.stringify({ mode: 'all', selectedCompanyIds: companyIds }));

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
    if (mode !== 'active') {
        // Do not start interacting with filters while the async company selector
        // is still applying the saved scope and its initial page reset.
        await waitFor(() => expect(mocks.page.mock.lastCall?.[6]).toEqual(companyIds));
    }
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
        page, 20, expect.objectContaining(value), null, 'desc', 'list61', companyIds,
    );
    await waitFor(() => listQuery(1));
    fireEvent.click(screen.getByRole('button', { name: 'Наступна сторінка' }));
    await waitFor(() => listQuery(2));
    viewport.scrollTop = 285;
    const detail = screen.getAllByRole(mode === 'active' ? 'link' : 'button', { name: 'Деталі' }).at(-1)!;
    expect(detail).toBeVisible();
    if (mode === 'all-preview') {
        fireEvent.click(screen.getAllByRole('button', { name: 'Перегляд декларації' }).at(-1)!);
        fireEvent.click(screen.getByRole('button', { name: 'Відкрити повні деталі' }));
    } else {
        fireEvent.click(detail);
    }
    expect(location.pathname).toBe(`${archivePath}/fixture`);
    expect(await screen.findByRole('heading', { name: 'Бланк МД' })).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Завантажити PDF' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(filename));
    expect(fetchPdf).toHaveBeenCalledWith('/api/archive/pdf/fixture', { cache: 'no-store' });
    expect(location.pathname).toBe(`${archivePath}/fixture`);

    viewport.scrollTop = 0;
    const beforeReturn = mocks.page.mock.calls.length;
    if (mode === 'changed') mocks.companies.mockResolvedValue({ success: true, companies: [active] });
    fireEvent.click(screen.getByRole('button', { name: 'До архіву' }));
    expect(mocks.back).toHaveBeenCalledOnce();
    if (mode === 'changed') {
        // The current company's unfiltered first page can reuse the SSR data
        // now that hydration keeps the same descending sort as the seed.
        await waitFor(() => {
            expect(search()).toHaveValue('');
            expect(screen.getByText('Сторінка 1 із 3')).toBeVisible();
        });
        expect(scrollTo).not.toHaveBeenCalled();
        expect(mocks.page.mock.calls.slice(beforeReturn).every(call => call[2]?.searchTerm !== query.searchTerm)).toBe(true);
        fireEvent.change(search(), { target: { value: 'active scope only' } });
        await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith(
            1, 20, expect.objectContaining({ searchTerm: 'active scope only' }), null, 'desc', 'list61', [active.id],
        ));
        return;
    }
    await waitFor(() => expect(search()).toHaveValue(query.searchTerm));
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

it.each([false, true])('restores the manual two-company selection after a notification link (revoked: %s)', async revoked => {
    history.replaceState({}, '', archivePath + '?notice=synthetic');
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const active = { id: 'fixture-company', edrpou: '00000000', name: 'Демо' };
    const other = { id: 'fixture-client', edrpou: '00000001', name: 'Клієнт' };
    mocks.companies.mockResolvedValue({ success: true, companies: [active, other] });
    mocks.page.mockResolvedValue({ declarations: [record], total: 1, totalPages: 1 });
    render(<Flow linked />);
    const picker = await screen.findByRole('button', { name: /Вибрано: 1/ });
    fireEvent.click(picker);
    const option = await screen.findByText('Клієнт');
    fireEvent.click(option.closest('label') ?? option);
    await waitFor(() => expect(mocks.page.mock.lastCall?.[6]).toEqual([active.id, other.id]));
    const search = screen.getByRole('textbox', { name: 'Пошук декларацій' });
    fireEvent.change(search, { target: { value: 'manual-selection' } });
    fireEvent.click(screen.getByRole('button', { name: 'Змінити напрямок сортування' }));
    await waitFor(() => {
        expect(mocks.page.mock.lastCall?.[2]?.searchTerm).toBe('manual-selection');
        expect(mocks.page.mock.lastCall?.slice(3, 5)).toEqual(['registeredDate','asc']);
    });
    fireEvent.click(screen.getAllByRole('link', { name: 'Деталі' })[0]);
    expect(location.pathname).toBe(archivePath + '/fixture');

    if (revoked) mocks.companies.mockResolvedValue({ success: true, companies: [active] });
    const before = mocks.page.mock.calls.length;
    fireEvent.click(await screen.findByRole('button', { name: 'До архіву' }));
    expect(location.search).toBe('?notice=synthetic');
    if (revoked) {
        expect(await screen.findByRole('link', { name: 'Відкрити архів і вибрати компанії' })).toBeVisible();
        expect(mocks.page.mock.calls.slice(before)).toEqual([]);
    } else {
        expect(await screen.findByRole('button', { name: /Вибрано: 2/ })).toBeVisible();
        await waitFor(() => expect(mocks.page.mock.lastCall).toEqual([
            1, 20, expect.objectContaining({ searchTerm: 'manual-selection' }), 'registeredDate', 'asc', 'list61', [active.id, other.id], true,
        ]));
        expect(mocks.page.mock.calls.slice(before).every(call => call[6]?.length === 2)).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: /Вибрано: 2/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Клієнт/ }));
        await waitFor(() => expect(mocks.page.mock.lastCall?.[6]).toEqual([active.id]));
    }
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
    fireEvent.click(companies.getByRole('button', { name: 'Всі' }));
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
        null, 'desc', 'list61', companyIds));
}, 15000);

it('uses the latest account template when starting an Excel preview, not stale browser preferences', async () => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: true, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    localStorage.setItem('exportColumns', '{"mrn":false}');
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    mocks.page.mockResolvedValue({ declarations: [record], total: 1, totalPages: 1 });
    mocks.companies.mockResolvedValue({ success: true, companies: [] });
    mocks.excelPreference.mockResolvedValue({ ok: true, storage: 'account', preset: { columns: ['mrn'], order: ['mrn', 'mdNumber'] } });
    const fetchPreview = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ found: 1, ready: 1, skipped: 0 }) });
    vi.stubGlobal('fetch', fetchPreview);
    render(<main><Archive declarations={[record]} total={1} totalPages={1}
        activeCompanyId="fixture-company" archiveFormPilot archiveReturnUserId="fixture-owner" /></main>);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Експорт в Excel' }))[0]);
    await waitFor(() => expect(fetchPreview).toHaveBeenCalledWith(
        expect.stringContaining('columns=mrn&columnOrder=mrn%2CmdNumber'),
        expect.any(Object),
    ));
    expect(await screen.findByRole('heading', { name: 'Перед експортом в Excel' })).toBeInTheDocument();
});

it.each(['selected', 'all'] as const)('renders the released archive for %s without showing a previous selection', async mode => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: true, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const active = { id: record.companyId, edrpou: '00000000', name: 'Демо' };
    const other = { id: 'fixture-client', edrpou: '00000001', name: 'Клієнт' };
    const companyIds = mode === 'selected' ? [other.id] : [active.id, other.id];
    localStorage.setItem('companyFilter', JSON.stringify({ mode, selectedCompanyIds: companyIds }));
    mocks.companies.mockResolvedValue({ success: true, companies: [active, other] });

    const partnerWinner = { ...record, id: 'authorized-client-row', companyId: other.id };
    let finish!: (result: { declarations: typeof record[]; total: number; totalPages: number }) => void;
    mocks.page.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<main><Archive declarations={[record]} total={1} totalPages={1}
        activeCompanyId={active.id} archiveFormPilot archiveFormRollout archiveReturnUserId="fixture-owner" /></main>);

    await waitFor(() => expect(mocks.page.mock.lastCall?.[6]).toEqual(companyIds));
    expect(mocks.page.mock.lastCall?.slice(3, 5)).toEqual([null, 'desc']);
    expect(screen.queryByRole('link', { name: 'Деталі' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Завантажуємо декларації вибраних компаній');
    finish({ declarations: [partnerWinner], total: 1, totalPages: 1 });

    const modern = await screen.findByRole('region', { name: 'Список декларацій' });
    for (const link of within(modern).getAllByRole('link', { name: 'Деталі' })) {
        expect(link).toHaveAttribute('href', `${archivePath}/${partnerWinner.id}`);
    }
    fireEvent.change(screen.getByRole('textbox', { name: 'Пошук декларацій' }), { target: { value: 'клієнт' } });
    await waitFor(() => expect(mocks.page).toHaveBeenLastCalledWith(1, 20,
        expect.objectContaining({ searchTerm: 'клієнт' }), null, 'desc', 'list61', companyIds));
    // No data returned after authorization was withdrawn. Do not replace this
    // explicit scope with the active company's seeded list.
    finish({ declarations: [], total: 0, totalPages: 0 });
    await waitFor(() => expect(within(modern).queryByRole('link', { name: 'Деталі' })).not.toBeInTheDocument());
    expect(mocks.page.mock.calls.every(call => JSON.stringify(call[6]) === JSON.stringify(companyIds))).toBe(true);
}, 15000);
it('disables Excel until the archive company scope is ready', async () => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    let finishCompanyList!: (value: { success: boolean; companies: Array<{ id: string; edrpou: string; name: string }> }) => void;
    mocks.companies.mockImplementationOnce(() => new Promise(resolve => { finishCompanyList = resolve; }));
    mocks.page.mockResolvedValue({ declarations: [record], total: 1, totalPages: 1 });
    mocks.excelPreference.mockResolvedValue({ ok: true, storage: 'browser', preset: null });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ found: 1, ready: 1, skipped: 0 })));
    vi.spyOn(HTMLDialogElement.prototype, 'showModal').mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (this: HTMLDialogElement) { this.open = false; });

    render(<main><Archive declarations={[record]} total={1} totalPages={1} activeCompanyId={record.companyId}
        archiveFormPilot archiveFormRollout archiveReturnUserId="fixture-owner" /></main>);
    const button = screen.getAllByRole('button', { name: 'Експорт в Excel' })[0];
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(mocks.excelPreference).not.toHaveBeenCalled();
    finishCompanyList({ success: true, companies: [{ id: record.companyId, edrpou: '00000000', name: 'Демо' }] });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(await screen.findByRole('heading', { name: 'Перед експортом в Excel' })).toBeInTheDocument();
    expect(mocks.excelPreference).toHaveBeenCalledTimes(1);
});

it('previews and confirms the frozen combined-company selection with the server token', async () => {
    history.replaceState({}, '', archivePath);
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: true, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    const ids = [record.companyId, 'fixture-client'];
    localStorage.setItem('companyFilter', JSON.stringify({ mode: 'all', selectedCompanyIds: ids }));
    mocks.companies.mockResolvedValue({ success: true, companies: [
        { id: ids[0], edrpou: '00000000', name: 'Демо' }, { id: ids[1], edrpou: '00000001', name: 'Клієнт' },
    ] });
    mocks.page.mockResolvedValue({ declarations: [record], total: 1, totalPages: 1 });
    mocks.excelPreference.mockResolvedValue({ ok: true, storage: 'account', preset: { columns: ['mrn'], order: ['mrn'] } });
    const token = 'a'.repeat(64);
    const requested: URLSearchParams[] = [];
    let finishDownload!: (response: Response) => void;
    const pendingDownload = new Promise<Response>(resolve => { finishDownload = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (request: string) => {
        const query = new URL(request, 'http://localhost').searchParams;
        requested.push(query);
        return query.has('preview')
            ? Response.json({ found: 2, ready: 1, skipped: 1, selection: token })
            : pendingDownload;
    }));
    vi.stubGlobal('URL', class extends URL {
        static createObjectURL = vi.fn(() => 'blob:fixture-download');
        static revokeObjectURL = vi.fn();
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    render(<main><Archive declarations={[record]} total={1} totalPages={1} activeCompanyId={ids[0]}
        archiveFormPilot archiveFormRollout archiveReturnUserId="fixture-owner" /></main>);
    await waitFor(() => expect(mocks.page.mock.lastCall?.[6]).toEqual(ids));
    fireEvent.click(screen.getAllByRole('button', { name: 'Експорт в Excel' })[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Завантажити XLSX' }));
    const progress = await screen.findByRole('progressbar', { name: 'Підготовка файлу Excel' });
    expect(progress).toHaveClass('overflow-hidden');
    expect(progress.firstElementChild).toHaveClass('animate-shimmer');
    finishDownload(new Response('fixture', { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } }));
    await waitFor(() => expect(screen.queryByRole('progressbar', { name: 'Підготовка файлу Excel' })).not.toBeInTheDocument());
    expect(requested).toHaveLength(2);
    expect(requested[0].get('companyIds')).toBe(ids.join(','));
    expect(requested[1].get('companyIds')).toBe(ids.join(','));
    expect(requested[1].get('columns')).toBe('mrn');
    expect(requested[1].get('expectedCounts')).toBe('2,1');
    expect(requested[1].get('expectedSelection')).toBe(token);
});


it('names and submits the explicitly selected company for deletion by period', async () => {
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));

    const other = { id: 'fixture-client', edrpou: '00000001', name: 'Компанія Б', role: 'MEMBER' };
    mocks.companies.mockResolvedValue({ success: true, companies: [
        { id: 'fixture-company', edrpou: '00000000', name: 'Компанія А', role: 'OWNER' }, other,
    ] });
    mocks.page.mockResolvedValue({ declarations: [], total: 0, totalPages: 1 });
    mocks.deletePeriod.mockResolvedValue({ success: true, count: 0 });
    const approve = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    render(<Archive declarations={[]} activeCompanyId="fixture-company" initialCompanyIds={[other.id]} archiveFormPilot archiveFormRollout />);
    const open = await screen.findAllByRole('button', { name: 'Видалити за період' });
    await waitFor(() => expect(open[0]).toBeEnabled());
    fireEvent.click(open[0]);
    const dialog = within(screen.getByRole('dialog', { name: 'Видалити декларації за період' }));
    expect(dialog.getByText('Компанія Б')).toBeVisible();
    fireEvent.change(dialog.getByLabelText('Дата початку'), { target: { value: '2026-12-01' } });
    fireEvent.change(dialog.getByLabelText('Дата кінця'), { target: { value: '2026-12-02' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Видалити' }));
    await waitFor(() => expect(mocks.deletePeriod).toHaveBeenCalledWith(new Date('2026-12-01'), new Date('2026-12-02'), other.id));
    expect(approve).toHaveBeenCalledWith(expect.stringContaining('Компанія Б'));
});


it('does not offer deletion by period while viewing more than one company', async () => {
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const companies = [
        { id: 'fixture-company', edrpou: '00000000', name: 'Компанія А', role: 'OWNER' },
        { id: 'fixture-client', edrpou: '00000001', name: 'Компанія Б', role: 'OWNER' },
    ];
    localStorage.setItem('companyFilter', JSON.stringify({ mode: 'all', selectedCompanyIds: companies.map(c => c.id) }));
    mocks.companies.mockResolvedValue({ success: true, companies });
    mocks.page.mockResolvedValue({ declarations: [], total: 0, totalPages: 1 });
    render(<Archive declarations={[]} activeCompanyId="fixture-company" archiveFormPilot archiveFormRollout />);
    await waitFor(() => expect(mocks.page.mock.lastCall?.[6]).toEqual(companies.map(c => c.id)));
    for (const button of screen.getAllByRole('button', { name: 'Видалити за період' })) expect(button).toBeDisabled();
    expect(mocks.deletePeriod).not.toHaveBeenCalled();
});

it('names the row company and blocks mixed-company deletion from the same page', async () => {
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    const companies = [
        { id: record.companyId, edrpou: '00000000', name: 'Компанія А', role: 'OWNER' },
        { id: 'fixture-client', edrpou: '00000001', name: 'Компанія Б', role: 'MEMBER' },
    ];
    const foreign = { ...record, id: 'other-row', companyId: companies[1].id, mrn: '26UA209000000987D0', xmlData: null };
    localStorage.setItem('companyFilter', JSON.stringify({ mode: 'all', selectedCompanyIds: companies.map(c => c.id) }));
    mocks.companies.mockResolvedValue({ success: true, companies });
    mocks.page.mockResolvedValue({ declarations: [record, foreign], total: 2, totalPages: 1 });
    mocks.deleteOne.mockResolvedValue({ success: true });
    mocks.deleteRows.mockResolvedValue({ success: true, count: 1 });
    const approve = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<Archive declarations={[record]} activeCompanyId={record.companyId} archiveFormPilot archiveFormRollout />);
    const foreignDeletes = await screen.findAllByRole('button', { name: 'Видалити ' + foreign.mrn });
    await waitFor(() => expect(foreignDeletes[0]).toBeEnabled());
    fireEvent.click(foreignDeletes[0]);
    expect(approve).toHaveBeenLastCalledWith(expect.stringContaining('Компанія Б'));
    expect(mocks.deleteOne).not.toHaveBeenCalled();

    const foreignBox = screen.getAllByRole('checkbox', { name: 'Вибрати ' + foreign.mrn })[0];
    fireEvent.click(foreignBox);
    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Вибрати ' + sampleMrn })[0]);
    expect(screen.getByText('Для видалення виберіть декларації однієї компанії.')).toBeVisible();
    for (const button of screen.getAllByRole('button', { name: 'Видалити вибрані (2)' })) expect(button).toBeDisabled();
    expect(mocks.deleteRows).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByRole('checkbox', { name: 'Вибрати ' + sampleMrn })[0]);
    approve.mockReturnValue(true);
    fireEvent.click(screen.getAllByRole('button', { name: 'Видалити вибрані (1)' })[0]);
    await waitFor(() => expect(mocks.deleteRows).toHaveBeenCalledWith([foreign.id], foreign.companyId));
    expect(approve).toHaveBeenLastCalledWith(expect.stringContaining('Компанія Б'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Видалити вибрані (1)' })).not.toBeInTheDocument());

    // The pending query must not carry checked IDs into a new result set.
    fireEvent.click(foreignBox);
    expect(screen.getAllByRole('button', { name: 'Видалити вибрані (1)' }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Змінити напрямок сортування' }));
    expect(screen.queryByRole('button', { name: 'Видалити вибрані (1)' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Видалити ' + foreign.mrn })[0]).toBeEnabled());
    fireEvent.click(screen.getAllByRole('button', { name: 'Видалити ' + foreign.mrn })[0]);
    await waitFor(() => expect(mocks.deleteOne).toHaveBeenCalledWith(foreign.id, foreign.companyId));
});

it('does not replace a linked archive scope revoked before client hydration', async () => {
    vi.stubGlobal('matchMedia', vi.fn((media: string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    mocks.companies.mockResolvedValue({success:true, companies: [
        {id:record.companyId, name:'Доступна компанія', edrpou:'00000000',role:'OWNER'},
    ]});
    const linked = ['no-longer-allowed'];
    render(<Archive declarations={[]} initialCompanyIds={linked} activeCompanyId={record.companyId}
        archiveFormPilot archiveFormRollout />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Компанії з посилання більше не доступні');
    expect(screen.getByRole('link',{name:'Відкрити архів і вибрати компанії'})).toHaveAttribute('href','/dashboard/archive');
    expect(mocks.page).not.toHaveBeenCalled();
});

it('waits for the archive selection, exports that scope, and never falls back to the header on reset', async () => {
    vi.stubGlobal('matchMedia', vi.fn((media:string) => ({
        matches: false, media, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    })));
    mocks.companies.mockResolvedValue({success:true,companies:[
        {id:'fixture-company',name:'Компанія А',edrpou:'00000000'},
        {id:'fixture-client',name:'Компанія Б',edrpou:'00000001'},
    ]});
    mocks.page.mockResolvedValue({declarations:[],total:0,totalPages:0});
    mocks.excelPreference.mockResolvedValue({ok:true,storage:'account',preset:null});
    const request = vi.fn(async (_url:string) => Response.json({found:0,ready:0,skipped:0,selection:'a'.repeat(64)}));
    vi.stubGlobal('fetch',request);
    render(<Archive declarations={[]} total={0} totalPages={0}
        archiveReturnUserId="fixture-owner" independentCompanyScope archiveFormPilot archiveFormRollout />);
    await screen.findByText(/Оберіть компанії, щоб переглянути/);
    expect(mocks.page).not.toHaveBeenCalled();
    const exportButton = screen.getAllByRole('button',{name:'Експорт в Excel'})[0];
    expect(exportButton).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:/Фільтр компаній/}));
    expect(screen.queryByRole('button',{name:'Тільки активна'})).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button',{name:/^Всі$/}));
    await waitFor(() => expect(mocks.page.mock.lastCall?.slice(6)).toEqual([['fixture-company','fixture-client'],true]));
    fireEvent.click(exportButton);
    await waitFor(() => expect(request.mock.calls.length).toBeGreaterThan(0));
    const query = new URL(request.mock.calls[0][0],location.origin).searchParams;
    expect(query.get('scope')).toBe('selected');
    expect(query.get('companyIds')).toBe('fixture-company,fixture-client');
    fireEvent.click(screen.getByRole('button',{name:'До архіву'}));
    fireEvent.click(screen.getByRole('button',{name:/^Скинути$/}));
    expect(await screen.findByText(/Оберіть компанії, щоб переглянути/)).toBeVisible();
    expect(exportButton).toBeDisabled();
    expect(mocks.page.mock.calls.every(args => args[6]?.length && args[7] === true)).toBe(true);
});

