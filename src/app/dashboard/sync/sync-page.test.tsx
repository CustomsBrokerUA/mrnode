import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SyncPage from './page';
import { ScopedBackgroundSync } from '@/components/company-background-sync';

const { search } = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock('next/navigation', () => ({ useSearchParams: search }));
import { BACKGROUND_SYNC_UPDATED_EVENT } from '@/components/background-sync-indicator';

const { list, restore, missingDetails, queueDetail, companyOptions } = vi.hoisted(() => ({ list: vi.fn(), restore: vi.fn(), missingDetails: vi.fn(), queueDetail:vi.fn(), companyOptions:vi.fn() }));
vi.mock('@/actions/manual-background-detail',()=>({listMissingAutomaticDetails:missingDetails,queueSingleAutomaticDetail:queueDetail}));
vi.mock('@/actions/deleted-declarations', () => ({
    listDeletedDeclarations: list,
    queueDeletedDeclarationRestores: restore,
}));
const legacy = vi.hoisted(() => ({ missing: vi.fn(), history: vi.fn(), job: vi.fn(), quick: vi.fn() }));
vi.mock('@/actions/sync-incremental', () => ({ syncFromLastSync: legacy.quick }));
vi.mock('@/actions/sync', () => ({
    getDeclarationsWithoutDetails: legacy.missing,
    getSyncHistory: legacy.history,
    getSyncJobStatus: legacy.job,
}));
vi.mock('./company-options', () => ({ getSyncCompanyOptions: companyOptions }));
vi.mock('@/components/sync-periods-status-bar', () => ({ default: ({ companyId }: { companyId: string }) => <p>Періоди: {companyId}</p> }));

const fetchStatus = vi.fn();
const active = { enabled: true, status: 'waiting', pendingDays: 3, pendingDetails: 2 };
const item = (suffix: number, eligible = true) => ({
    id: `internal-id-${suffix}`, mrn: `SYNTHETIC-MRN-${suffix}`, deletedAt: '2026-11-20T12:00:00Z', archiveDate: '2025-11-19T12:00:00Z', eligible,
});
const manualTitle = 'Запуск Синхронізації';

beforeEach(() => {
    vi.stubGlobal('fetch', fetchStatus);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    legacy.missing.mockResolvedValue({ success: true, declarations: [] });
    legacy.history.mockResolvedValue({ success: true, history: [] });
    legacy.job.mockResolvedValue({ success: true, job: null });
    list.mockResolvedValue({ success: true, items: [], canRestore: true });
    missingDetails.mockResolvedValue(null);
    companyOptions.mockResolvedValue([]);
    search.mockReturnValue(new URLSearchParams());
});

afterEach(() => {
    cleanup();
    vi.resetAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('Sync page', () => {
    const scoped = () => <ScopedBackgroundSync.Provider value="header-company"><SyncPage /></ScopedBackgroundSync.Provider>;
    const options = [
        { id: 'a', name: 'Тест А', edrpou: '01234567' },
        { id: 'b', name: 'Тест Б', edrpou: '01234568' },
    ];

    it('keeps the modern synchronization heading before company selection and exposes only scoped status metrics', async () => {
        companyOptions.mockResolvedValue(options);
        fetchStatus.mockImplementation(async () => Response.json({ enabled: true, status: 'waiting', pendingDays: 3 }));
        render(scoped());
        const picker = await screen.findByRole('combobox', { name: 'Компанія для перегляду синхронізації' });
        const heading = screen.getByRole('heading', { name: 'Синхронізація' });
        expect(heading.compareDocumentPosition(picker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(fetchStatus).not.toHaveBeenCalled();
        fireEvent.change(picker, { target: { value: 'b' } });
        const region = within(await screen.findByRole('region', { name: 'Стан вибраної компанії' }));
        expect(screen.getAllByRole('heading', { name: 'Синхронізація' })).toHaveLength(1);
        expect(region.getByText('Очікуємо наступної автоматичної перевірки.')).toBeInTheDocument();
        expect(region.getByText('Днів залишилося перевірити')).toBeInTheDocument();
        expect(region.getByText('3')).toBeInTheDocument();
        expect(region.queryByText('Декларацій у черзі на деталі')).not.toBeInTheDocument();
        expect(fetchStatus.mock.calls.every(([url]) => url === '/api/background-sync?companyId=b')).toBe(true);
    });

    it('waits for local choice with several companies and keeps the selected company in links', async () => {
        companyOptions.mockResolvedValue(options);
        fetchStatus.mockImplementation(async (_url, init) => Response.json(init.method === 'POST' ? { enabled: true, status: 'idle' } : { ...active, status: 'blocked' }));
        render(scoped());
        const picker = await screen.findByRole('combobox');
        expect(picker).toHaveValue('');
        expect(fetchStatus).not.toHaveBeenCalled();
        expect(list).not.toHaveBeenCalled();
        fireEvent.change(picker, { target: { value: 'b' } });
        expect(await screen.findByRole('link', { name: 'Відкрити архів декларацій' })).toHaveAttribute('href', '/dashboard/archive?company=b');
        expect(screen.getByRole('link', { name: 'Відкрити налаштування' })).toHaveAttribute('href', '/dashboard/settings?section=company&company=b');
        expect(fetchStatus.mock.calls.every(([url]) => url === '/api/background-sync?companyId=b')).toBe(true);
    });

    it('automatically names the sole company without a picker or a header fallback', async () => {
        companyOptions.mockResolvedValue(options.slice(1));
        fetchStatus.mockImplementation(async () => Response.json(active));
        render(scoped());
        expect(await screen.findByText('Тест Б')).toBeVisible();
        expect(await screen.findByText('Стан синхронізації')).toBeVisible();
        expect(screen.queryByRole('combobox', { name: 'Компанія для перегляду синхронізації' })).not.toBeInTheDocument();
        expect(fetchStatus.mock.calls.every(([url]) => url === '/api/background-sync?companyId=b')).toBe(true);
    });

    it('shows company management without fetching status when there are no companies', async () => {
        render(scoped());
        expect(await screen.findByRole('link', { name: 'Мої компанії' })).toHaveAttribute('href', '/dashboard/companies');
        expect(fetchStatus).not.toHaveBeenCalled();
        expect(list).not.toHaveBeenCalled();
    });

    it('pins direct links to the intended company and never falls back after revoked access', async () => {
        companyOptions.mockResolvedValue(options.slice(0,1));
        search.mockReturnValue(new URLSearchParams('company=b'));
        fetchStatus.mockImplementation(async () => Response.json({}, { status: 403 }));
        render(scoped());
        expect(await screen.findByRole('link', { name: 'Відкрити список компаній' })).toHaveAttribute('href', '/dashboard/sync');
        expect(fetchStatus.mock.calls.map(([url]) => url)).toEqual(['/api/background-sync?companyId=b']);
        expect(list).not.toHaveBeenCalled();
        expect(missingDetails).not.toHaveBeenCalled();
    });

    it.each(['company=', 'company=a&company=b', 'company=%2F'])('stops on an invalid direct link: %s', async (query) => {
        search.mockReturnValue(new URLSearchParams(query));
        render(scoped());
        expect(screen.getByRole('link', { name: 'Відкрити список компаній' })).toBeVisible();
        expect(fetchStatus).not.toHaveBeenCalled();
        expect(list).not.toHaveBeenCalled();
    });

    it('renders the real automatic check journal and archive link without manual controls', async () => {
        fetchStatus.mockResolvedValue(Response.json({
            ...active, lastSuccessfulCheckAt: '2026-12-06T10:00:00Z',
            activity: [{ fromDay: '2026-12-05', toDay: '2026-12-06', checkedAt: '2026-12-06T10:00:00Z',
                received: 9, added: 0, updated: 4, skippedDeleted: 2 }],
        }));
        render(<SyncPage />);
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
        expect(await screen.findByText('Стан синхронізації')).toBeInTheDocument();
        expect(screen.getByText('Отримано: 9 · Додано: 0 · Оновлено: 4 · Пропущено видалені: 2')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Відкрити архів декларацій' })).toHaveAttribute('href', '/dashboard/archive');
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
    });

    it('shows only the selected company journal, ignores late data and disables active-company actions', async () => {
        companyOptions.mockResolvedValue([
            { id: 'a', name: 'Тест А', edrpou: '01234567' },
            { id: 'b', name: 'Тест Б', edrpou: '01234568' },
        ]);
        let late: (value: Response) => void = () => {};
        const summary = (received: number) => Response.json({ ...active, activity: [{
            fromDay: '2026-12-05', toDay: '2026-12-06', checkedAt: '2026-12-06T10:00:00Z',
            received, added: 0, updated: 0, skippedDeleted: 0,
        }] });
        fetchStatus.mockImplementation((url: string) => url.endsWith('=a')
            ? new Promise<Response>(resolve => { late = resolve; })
            : Promise.resolve(summary(url.endsWith('=b') ? 22 : 11)));
        render(<SyncPage />);
        const picker = await screen.findByRole('combobox', { name: 'Компанія для перегляду синхронізації' });
        expect(await screen.findByText(/Отримано: 11/)).toBeVisible();
        await screen.findByRole('option', { name: /Тест А/ });
        fireEvent.change(picker, { target: { value: 'a' } });
        expect(screen.queryByText(/Отримано: 11/)).not.toBeInTheDocument();
        expect(screen.queryByText('Видалені декларації')).not.toBeInTheDocument();
        expect(screen.queryByRole('link', {name:'Відкрити архів декларацій'})).not.toBeInTheDocument();
        await waitFor(() => expect(fetchStatus).toHaveBeenLastCalledWith('/api/background-sync?companyId=a', expect.anything()));
        fireEvent.change(picker, { target: { value: 'b' } });
        expect(await screen.findByText(/Отримано: 22/)).toBeVisible();
        await act(async () => late(summary(99)));
        expect(screen.queryByText(/Отримано: 99/)).not.toBeInTheDocument();
        expect(queueDetail).not.toHaveBeenCalled();
        expect(restore).not.toHaveBeenCalled();

        fetchStatus.mockImplementation(async () => Response.json({}, { status: 403 }));
        act(() => window.dispatchEvent(new Event('online')));
        expect(await screen.findByText(/Стан синхронізації вибраної компанії недоступний/)).toBeVisible();
        expect(screen.queryByText(/Отримано: 22/)).not.toBeInTheDocument();
        expect(picker).toHaveValue('b');
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
        fetchStatus.mockImplementation(async () => summary(11));
        fireEvent.change(picker, { target: { value: '' } });
        expect(await screen.findByText(/Отримано: 11/)).toBeVisible();
        expect(screen.getByRole('combobox',{name:'Компанія для перегляду синхронізації'})).toBe(picker);
        expect(screen.getByRole('link',{name:'Відкрити архів декларацій'})).toBeVisible();
    });

    it('names the company before bulk restore and discards a confirmation on company switch', async () => {
        companyOptions.mockResolvedValue([
            {id:'a',name:'Тест А',edrpou:'01000001'}, {id:'b',name:'Тест Б',edrpou:'01000002'},
        ]);
        fetchStatus.mockImplementation(async () => Response.json(active));
        list.mockImplementation(async (_cursor, _filter, scope) => ({
            success:true, company:{id:scope??'a',name:scope==='b'?'Тест Б':'Тест А'},
            items:[item(scope==='b'?2:1)],canRestore:true,eligibleCount:1,totalCount:1,
        }));
        restore.mockResolvedValue({success:true,queued:1,alreadyQueued:0});
        render(<SyncPage />);
        const chooser=await screen.findByRole('combobox',{name:'Компанія для перегляду синхронізації'});
        fireEvent.change(chooser,{target:{value:'b'}});
        fireEvent.click(await screen.findByRole('checkbox',{name:/Вибрати всі за весь час/}));
        fireEvent.click(screen.getByRole('button',{name:'Відновити вибрані'}));
        expect(screen.getByRole('region',{name:'Підтвердження відновлення'})).toHaveTextContent(/Тест Б.*всі доступні/);
        expect(restore).not.toHaveBeenCalled();
        fireEvent.change(chooser,{target:{value:'a'}});
        expect(screen.queryByRole('region',{name:'Підтвердження відновлення'})).not.toBeInTheDocument();
        expect(restore).not.toHaveBeenCalled();
        await screen.findByRole('checkbox',{name:/SYNTHETIC-MRN-1/});
        fireEvent.change(chooser,{target:{value:'b'}});
        fireEvent.click(await screen.findByRole('checkbox',{name:/Вибрати всі за весь час/}));
        fireEvent.click(screen.getByRole('button',{name:'Відновити вибрані'}));
        fireEvent.click(screen.getByRole('button',{name:'Додати відновлення до черги'}));
        expect(await screen.findByText(/Додано до черги: 1/)).toBeVisible();
        expect(restore).toHaveBeenCalledExactlyOnceWith({filter:{basis:'deleted'}},{companyId:'b',mode:'selected'});
    });

    it('distinguishes a failed attempt, last success and earliest retry in Kyiv time', async () => {
        fetchStatus.mockResolvedValue(Response.json({
            ...active, lastSuccessfulCheckAt: '2026-12-06T10:00:00Z',
            lastAttempt: { at: '2026-12-06T10:10:00Z', kind: 'list', result: 'rate-limit', raw: 'secret-provider-info' },
            nextCheckNotBefore: '2026-12-06T10:40:00Z',
        }));
        render(<SyncPage />);
        expect(await screen.findByText('Пауза через обмеження частоти запитів')).toBeVisible();
        expect(screen.getByText(/12:00/)).toBeVisible();
        expect(screen.getByText(/12:10/)).toBeVisible();
        expect(screen.getByText(/12:40/)).toBeVisible();
        expect(screen.queryByText(/secret-provider-info/)).not.toBeInTheDocument();
    });

    it('opens the one-item queue in automatic status when the server returns member access', async () => {
        fetchStatus.mockResolvedValue(Response.json(active));
        missingDetails.mockResolvedValue({companyId:'synthetic-selected-company',items:[{id:'synthetic-md',mrn:'SYNTHETIC-MD'}],needsToken:false});
        queueDetail.mockResolvedValue({ok:true,status:'queued'});
        render(<SyncPage />);
        fireEvent.change(await screen.findByRole('combobox',{name:'Митна декларація'}),{target:{value:'synthetic-md'}});
        fireEvent.click(screen.getByRole('button',{name:'Додати одну МД до черги'}));
        expect(await screen.findByText(/Додано до фонової черги. Дані ще не отримано/)).toBeVisible();
        expect(queueDetail).toHaveBeenCalledExactlyOnceWith('synthetic-selected-company','synthetic-md');
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
    });

    it('does not invent data for a pilot that has not run yet', async () => {
        fetchStatus.mockResolvedValue(Response.json({ enabled: true, status: 'idle', activity: [] }));
        render(<SyncPage />);
        expect(await screen.findByText('Поки немає записів про фонові перевірки.')).toBeInTheDocument();
        expect(screen.getByText('Ще немає')).toBeInTheDocument();
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
    });

    it('only restores legacy controls after the current successful response says disabled', async () => {
        companyOptions.mockResolvedValue(options.map(option => ({ ...option, role: 'MEMBER' })));
        fetchStatus.mockResolvedValueOnce(Response.json(active))
            .mockResolvedValueOnce(Response.json({}, { status: 503 }))
            .mockImplementation(async () => Response.json({ enabled: false }));
        render(<SyncPage />);
        await screen.findByText('Стан синхронізації');
        act(() => window.dispatchEvent(new Event(BACKGROUND_SYNC_UPDATED_EVENT)));
        expect(await screen.findByText(/Показуємо останні доступні дані/)).toBeInTheDocument();
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
        act(() => window.dispatchEvent(new Event('online')));
        await screen.findByRole('option', { name: 'Виберіть компанію' });
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
        expect(legacy.history).not.toHaveBeenCalled();
        fireEvent.change(screen.getByRole('combobox', {name:'Компанія для перегляду синхронізації'}), {target:{value:'b'}});
        expect(await screen.findByText(manualTitle)).toBeVisible();
        expect(screen.getByText(/Резервна ручна синхронізація:/)).toHaveTextContent('Тест Б');
        await waitFor(() => {
            expect(legacy.history).toHaveBeenCalledExactlyOnceWith(4, 'b');
            expect(legacy.missing).toHaveBeenCalledExactlyOnceWith('b');
            expect(legacy.job).toHaveBeenCalledExactlyOnceWith('b');
        });
        fetchStatus.mockClear();
        act(() => {
            window.dispatchEvent(new Event('companySwitchStart'));
            window.dispatchEvent(new Event('companySwitchEnd'));
        });
        expect(screen.getByText(manualTitle)).toBeVisible();
        expect(fetchStatus).not.toHaveBeenCalled();
    });

    it('confirms the selected company before quick sync and scopes the periods panel', async () => {
        const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
        companyOptions.mockResolvedValue(options.map(option => ({ ...option, role: 'MEMBER' })));
        fetchStatus.mockImplementation(async () => Response.json({ enabled: false }));
        legacy.quick.mockResolvedValue({ success: true, message: 'Оновлено' });
        render(<SyncPage />);
        fireEvent.change(await screen.findByRole('combobox', {name:'Компанія для перегляду синхронізації'}), {target:{value:'b'}});
        const quick = await screen.findByRole('button', { name: 'Синхронізувати з останнього завантаження' });
        expect(screen.getByText('Періоди: b')).toBeVisible();
        fireEvent.click(quick);
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Тест Б'));
        expect(legacy.quick).not.toHaveBeenCalled();
        fireEvent.click(quick);
        expect(await screen.findByText('Оновлено')).toBeVisible();
        expect(legacy.quick).toHaveBeenCalledExactlyOnceWith('b');
    });

    it('auto-selects a sole reserve company and keeps viewer controls disabled', async () => {
        companyOptions.mockResolvedValue([{ ...options[0], role: 'VIEWER' }]);
        fetchStatus.mockImplementation(async () => Response.json({ enabled: false }));
        render(<SyncPage />);
        expect(await screen.findByText(/Для цієї ролі доступний лише перегляд/)).toBeVisible();
        expect(screen.queryByRole('combobox', {name:'Компанія для перегляду синхронізації'})).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name:/Завантажити список декларацій/})).toBeDisabled();
        await waitFor(() => expect(legacy.history).toHaveBeenCalledExactlyOnceWith(4, 'a'));
    });

    it('does not expose the reserve controls in automatic-only mode', async () => {
        companyOptions.mockResolvedValue([{ ...options[1], role: 'OWNER' }]);
        fetchStatus.mockImplementation(async () => Response.json({ enabled: false }));
        render(scoped());
        expect(await screen.findByText(/Стан синхронізації вибраної компанії недоступний/)).toBeVisible();
        expect(legacy.history).not.toHaveBeenCalled();
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
    });

    it('never reveals legacy controls on unauthorized responses or stale tenant responses', async () => {
        let respond: (value: Response) => void = () => {};
        fetchStatus.mockImplementationOnce(() => new Promise<Response>((resolve) => { respond = resolve; }))
            .mockResolvedValueOnce(Response.json({ enabled: false }, { status: 401 }));
        render(<SyncPage />);
        await waitFor(() => expect(fetchStatus).toHaveBeenCalledTimes(1));
        act(() => {
            window.dispatchEvent(new Event('companySwitchStart'));
            window.dispatchEvent(new Event('companySwitchEnd'));
        });
        expect(await screen.findByText(/Стан синхронізації поки недоступний/)).toBeInTheDocument();
        await act(async () => respond(Response.json({ enabled: false })));
        expect(screen.queryByText(manualTitle)).not.toBeInTheDocument();
        expect(list).not.toHaveBeenCalled();
    });

    it('queues every selected eligible record without a small UI cap and follows completion', async () => {
        fetchStatus.mockResolvedValue(Response.json(active));
        const listResult = {
            success: true, items: [...Array.from({ length: 6 }, (_, i) => item(i + 1)), item(7, false)],
            canRestore: true, eligibleCount: 6, totalCount: 7,
        };
        const recent = (status: 'running' | 'restored') => [{ id: 'internal-recent', mrn: item(1).mrn, status, updatedAt: '2026-12-06T10:00:00Z' }];
        list.mockResolvedValueOnce(listResult)
            .mockResolvedValueOnce({ ...listResult, recentRestores: recent('running') })
            .mockResolvedValueOnce({ ...listResult, items: [item(7, false)], recentRestores: recent('restored') });
        restore.mockResolvedValue({ success: true, queued: 6, alreadyQueued: 1 });
        const { container } = render(<SyncPage />);
        expect(await screen.findByRole('checkbox', { name: /SYNTHETIC-MRN-7/ })).toBeDisabled();
        for (let i = 1; i <= 6; i++) {
            fireEvent.click(screen.getByRole('checkbox', { name: new RegExp(`SYNTHETIC-MRN-${i}`) }));
        }
        fireEvent.click(screen.getByRole('button', { name: 'Відновити вибрані' }));
        expect(await screen.findByText(/Додано до черги: 6. Уже в черзі: 1/)).toBeInTheDocument();
        expect(await screen.findByText('Останні спроби відновлення')).toBeInTheDocument();
        expect(restore).toHaveBeenCalledWith({ ids: [1, 2, 3, 4, 5, 6].map((i) => item(i).id) });
        act(() => window.dispatchEvent(new Event('online')));
        expect(await screen.findByText(/Відновлено в архіві/)).toBeInTheDocument();
        expect(container.textContent).not.toContain('internal-');
    });

    it('opens the native picker and queues all records by the applied archive date range, not just this page', async () => {
        fetchStatus.mockResolvedValue(Response.json(active));
        list.mockResolvedValue({ success: true, items: [item(1)], canRestore: true, totalCount: 180, eligibleCount: 151, nextCursor: 'opaque' });
        restore.mockResolvedValue({ success: true, queued: 149, alreadyQueued: 2 });
        render(<SyncPage />);
        await screen.findByRole('checkbox', { name: /SYNTHETIC-MRN-1/ });
        const from = screen.getByLabelText('Від');
        const picker = vi.fn();
        Object.defineProperty(from, 'showPicker', { configurable: true, value: picker });
        expect(from).toHaveAttribute('type', 'date');
        fireEvent.click(screen.getByRole('button', { name: 'Відкрити календар: Від' }));
        expect(picker).toHaveBeenCalledOnce();
        fireEvent.change(screen.getByLabelText('Тип дати'), { target: { value: 'archive' } });
        fireEvent.change(from, { target: { value: '2025-11-01' } });
        fireEvent.change(screen.getByLabelText('До'), { target: { value: '2025-11-30' } });
        expect(screen.getByRole('checkbox', { name: /Вибрати всі/ })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Застосувати' }));
        const filter = { basis: 'archive', from: '2025-11-01', to: '2025-11-30' };
        await waitFor(() => expect(list).toHaveBeenLastCalledWith(undefined, filter));
        fireEvent.click(await screen.findByRole('checkbox', { name: /Вибрати всі за період/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Відновити вибрані' }));
        expect(await screen.findByText(/Додано до черги: 149/)).toBeInTheDocument();
        expect(restore).toHaveBeenCalledWith({ filter });
    });

    it('rejects reversed ranges and lets the operator explicitly select the entire history', async () => {
        fetchStatus.mockResolvedValue(Response.json(active));
        list.mockResolvedValue({ success: true, items: [item(1)], canRestore: true, eligibleCount: 1, totalCount: 1 });
        restore.mockResolvedValue({ success: true, queued: 1, alreadyQueued: 0 });
        render(<SyncPage />);
        await screen.findByRole('checkbox', { name: /SYNTHETIC-MRN-1/ });
        fireEvent.change(screen.getByLabelText('Від'), { target: { value: '2025-12-01' } });
        fireEvent.change(screen.getByLabelText('До'), { target: { value: '2025-11-30' } });
        fireEvent.click(screen.getByRole('button', { name: 'Застосувати' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Початкова дата');
        expect(list).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Усі дати' }));
        fireEvent.click(await screen.findByRole('checkbox', { name: /Вибрати всі за весь час/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Відновити вибрані' }));
        expect(await screen.findByText(/Додано до черги: 1/)).toBeInTheDocument();
        expect(restore).toHaveBeenCalledWith({ filter: { basis: 'deleted' } });
    });

    it('loads another cursor page and preserves selection without duplicating overlapping rows', async () => {
        fetchStatus.mockResolvedValue(Response.json(active));
        list.mockResolvedValueOnce({ success: true, items: [item(1)], canRestore: true, nextCursor: 'opaque-page-2' })
            .mockResolvedValueOnce({ success: true, items: [item(1), item(2)], canRestore: true, nextCursor: null });
        render(<SyncPage />);
        fireEvent.click(await screen.findByRole('checkbox', { name: /SYNTHETIC-MRN-1/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Показати ще' }));
        expect(await screen.findByRole('checkbox', { name: /SYNTHETIC-MRN-2/ })).not.toBeChecked();
        expect(screen.getByRole('checkbox', { name: /SYNTHETIC-MRN-1/ })).toBeChecked();
        expect(list).toHaveBeenLastCalledWith('opaque-page-2', { basis: 'deleted' });
        expect(screen.queryByRole('button', { name: 'Показати ще' })).not.toBeInTheDocument();
    });

    it('shows counts for recent outcomes and retries one failed item without clearing another selection', async () => {
        fetchStatus.mockResolvedValue(Response.json(active));
        const failed = { ...item(1), restoreState: 'failed' as const, restoreMessage: 'Митниця не відповіла' };
        const queued = { ...item(2), restoreState: 'queued' as const };
        const activity = (status: 'queued' | 'running' | 'restored' | 'failed', n: number) =>
            ({ id: 'receipt-' + n, mrn: item(n).mrn, updatedAt: '2026-12-06T10:00:00Z', status });
        list.mockResolvedValue({
            success: true, items: [failed, queued, item(3), { ...item(5, false), restoreState: 'failed', unavailableReason: 'Понад 3 роки.' }],
            canRestore: true, totalCount: 4, eligibleCount: 3,
            recentRestores: [activity('failed', 1), activity('queued', 2), activity('running', 6), activity('restored', 4)],
        });
        restore.mockResolvedValue({ success: true, queued: 1, alreadyQueued: 0 });
        render(<SyncPage />);
        const summary = await screen.findByRole('region', { name: 'Підсумок відновлення' });
        expect(summary).toHaveTextContent(/У черзі або в роботі2.*Відновлено1.*Не вдалося1/);
        const unrelated = screen.getByRole('checkbox', { name: /SYNTHETIC-MRN-3/ });
        fireEvent.click(unrelated);
        expect(screen.getByText('Вибрано: 1')).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: /SYNTHETIC-MRN-2/ })).toBeDisabled();
        expect(screen.queryByRole('button', { name: /Повторити відновлення: SYNTHETIC-MRN-5/ })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Повторити відновлення: SYNTHETIC-MRN-1' }));
        expect(await screen.findByText(/Додано до черги: 1/)).toBeInTheDocument();
        expect(restore).toHaveBeenCalledExactlyOnceWith({ ids: [failed.id] });
        expect(unrelated).toBeChecked();
    });

    it('offers no restoration action for a read-only account', async () => {
        fetchStatus.mockResolvedValue(Response.json({ ...active, status: 'blocked' }));
        list.mockResolvedValue({ success: true, items: [item(1)], canRestore: false });
        render(<SyncPage />);
        expect(await screen.findByRole('link', { name: 'Відкрити налаштування' })).toHaveAttribute('href', '/dashboard/settings?section=company');
        expect(await screen.findByRole('checkbox')).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Відновити вибрані' })).not.toBeInTheDocument();
        expect(restore).not.toHaveBeenCalled();
    });
});
