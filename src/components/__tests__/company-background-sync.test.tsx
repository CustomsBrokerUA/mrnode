import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AccountSyncDriver, CompanyBackgroundSync, ScopedBackgroundSync } from '../company-background-sync';

const snapshot = (status: 'syncing' | 'paused' | 'waiting' = 'syncing') =>
    Response.json({ enabled: true, status, pendingDays: 4 });

beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => snapshot()));
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

const surface = (ids: string[], name?: string) => (
    <ScopedBackgroundSync.Provider value="not-the-selected-company">
        <CompanyBackgroundSync companyIds={ids} companyName={name} />
    </ScopedBackgroundSync.Provider>
);

it('announces the company in view, never the header company or every company in a combined selection', async () => {
    const { rerender } = render(surface(['one', 'two']));
    expect(screen.getByRole('link', { name: 'Стан синхронізації за компаніями' })).toHaveAttribute('href', '/dashboard/sync');
    expect(fetch).not.toHaveBeenCalled();

    rerender(surface(['two'], 'Друга компанія'));
    expect(await screen.findByRole('status')).toHaveTextContent('Друга компанія:');
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/background-sync?companyId=two', expect.objectContaining({ method: 'POST' }));
    rerender(surface(['one', 'two']));
    expect(screen.queryByRole('status')).toBeNull();
    act(() => window.dispatchEvent(new Event('online')));
    expect(fetch).toHaveBeenCalledTimes(1);
});

it('never shows a late snapshot from the previous company or preserves it after a company denial', async () => {
    let finishOne!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finishOne = resolve; }))
        .mockImplementationOnce(async () => snapshot('waiting'))
        .mockImplementationOnce(async () => Response.json({}, { status: 403 }));
    const { rerender } = render(surface(['one'], 'Попередня'));
    rerender(surface(['two'], 'Поточна'));
    expect(await screen.findByRole('status')).toHaveTextContent('Поточна');
    await act(async () => finishOne(snapshot('paused')));
    expect(screen.getByRole('status')).not.toHaveTextContent('Попередня');
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(screen.queryByRole('status')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => url)).toEqual([
        '/api/background-sync?companyId=one', '/api/background-sync?companyId=two', '/api/background-sync?companyId=two',
    ]);
});

it('does not start requests for unready zero-company, demo, or legacy surfaces', () => {
    const { rerender } = render(surface([]));
    expect(fetch).not.toHaveBeenCalled();
    rerender(<CompanyBackgroundSync companyIds={['one']} />);
    expect(fetch).not.toHaveBeenCalled();
});

it('announces the local Sync choice without duplicating the status card', async () => {
    render(<ScopedBackgroundSync.Provider value="one">
        <CompanyBackgroundSync companyIds={['two']} syncPage />
    </ScopedBackgroundSync.Provider>);
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/background-sync?companyId=two', expect.objectContaining({method:'POST'}));
    await act(async () => {});
    expect(screen.queryByRole('status')).toBeNull();
});

it('while the account driver exists, scoped views are read-only and Sync does not duplicate GET/POST', async () => {
    const { rerender } = render(<AccountSyncDriver.Provider value={true}>{surface(['one'])}</AccountSyncDriver.Provider>);
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/background-sync?companyId=one', expect.objectContaining({ method: 'GET' }));
    rerender(<AccountSyncDriver.Provider value={true}><ScopedBackgroundSync.Provider value="one">
        <CompanyBackgroundSync companyIds={['two']} syncPage />
    </ScopedBackgroundSync.Provider></AccountSyncDriver.Provider>);
    expect(fetch).toHaveBeenCalledTimes(1);
});
