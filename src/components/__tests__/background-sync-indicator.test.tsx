import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BackgroundSyncIndicator from '../background-sync-indicator';

let visibility: DocumentVisibilityState;
let online: boolean;
let fetchMock: ReturnType<typeof vi.fn>;

function reply(value: unknown, status = 200) {
    return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

async function settle() {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
}

async function advance(ms: number) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

function methods() {
    return fetchMock.mock.calls.map(([, init]) => init.method);
}

describe('BackgroundSyncIndicator', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-06T12:00:00Z'));
        visibility = 'visible';
        online = true;
        vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
        vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
        fetchMock = vi.fn().mockImplementation(async () => reply({ enabled: true, status: 'up-to-date' }));
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        cleanup();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('announces visible presence at mount and every five minutes, never while hidden or offline', async () => {
        render(<BackgroundSyncIndicator onDataReady={vi.fn()} />);
        await settle();
        expect(methods()).toEqual(['POST']);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/background-sync');
        expect(fetchMock.mock.calls[0][1]).toMatchObject({ cache: 'no-store', credentials: 'same-origin' });
        expect(fetchMock.mock.calls[0][1].body).toBeUndefined();
        await advance(5 * 60 * 1000);
        expect(methods()).toEqual(['POST', 'POST']);

        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        await advance(5 * 60 * 1000);
        expect(methods()).toHaveLength(2);
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(methods()).toEqual(['POST', 'POST', 'POST']);

        online = false;
        window.dispatchEvent(new Event('offline'));
        await advance(5 * 60 * 1000);
        expect(methods()).toHaveLength(3);
        online = true;
        window.dispatchEvent(new Event('online'));
        await settle();
        expect(methods()).toEqual(['POST', 'POST', 'POST', 'POST']);
    });

    it('starts no request when mounted in a hidden tab', async () => {
        visibility = 'hidden';
        render(<BackgroundSyncIndicator onDataReady={vi.fn()} />);
        await advance(5 * 60 * 1000);
        expect(fetchMock).not.toHaveBeenCalled();
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(methods()).toEqual(['POST']);
    });

    it('does not overlap requests and drops stale responses after a company switch', async () => {
        let finishOld!: (value: Response) => void;
        fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { finishOld = resolve; }));
        render(<BackgroundSyncIndicator onDataReady={vi.fn()} />);
        await settle();
        expect(methods()).toEqual(['POST']);
        act(() => {
            window.dispatchEvent(new Event('companySwitchStart'));
            window.dispatchEvent(new Event('companySwitchEnd'));
        });
        expect(methods()).toEqual(['POST']);
        await act(async () => finishOld(reply({ enabled: true, status: 'blocked' })));
        expect(methods()).toEqual(['POST', 'POST']);
        expect(screen.queryByText(/Перевірте доступ до митниці/)).toBeNull();
        expect(screen.getByRole('status')).toHaveTextContent('За останньою перевіркою дані актуальні.');
    });

    it('reads pending progress and refreshes the first data immediately, with later refreshes coalesced', async () => {
        const onDataReady = vi.fn();
        fetchMock.mockImplementationOnce(async () => reply({
            enabled: true, status: 'syncing', pendingDays: 3, pendingDetails: 4,
        }));
        fetchMock.mockImplementation(async () => reply({
            enabled: true, status: 'syncing', lastCompletedAt: new Date().toISOString(),
        }));
        render(<BackgroundSyncIndicator onDataReady={onDataReady} />);
        await settle();
        expect(screen.getByRole('status')).toHaveTextContent('Днів до перевірки: 3.');
        expect(screen.getByRole('status')).toHaveTextContent('Декларацій без деталей: 4.');
        await advance(10_000);
        expect(methods()).toEqual(['POST', 'GET']);
        expect(onDataReady).toHaveBeenCalledTimes(1);
        await advance(50_000);
        expect(onDataReady).toHaveBeenCalledTimes(1);
        await advance(10_000);
        expect(onDataReady).toHaveBeenCalledTimes(2);
    });

    it('keeps the last successful snapshot on a transient status request failure', async () => {
        fetchMock.mockImplementationOnce(async () => reply({
            enabled: true, status: 'waiting', pendingDetails: 4,
        }));
        fetchMock.mockImplementationOnce(async () => reply({}, 503));
        render(<BackgroundSyncIndicator onDataReady={vi.fn()} />);
        await settle();
        await advance(10_000);
        expect(screen.getByRole('status')).toHaveTextContent('Не вдалося оновити статус синхронізації.');
        expect(screen.getByRole('status')).toHaveTextContent('Декларацій без деталей: 4.');
    });

    it.each([200, 401])('is quiet after a disabled or unauthenticated response (%i)', async status => {
        const onDisabled = vi.fn();
        fetchMock.mockImplementation(async () => reply({ enabled: false }, status));
        render(<BackgroundSyncIndicator onDataReady={vi.fn()} onDisabled={onDisabled} />);
        await settle();
        await advance(5 * 60 * 1000);
        expect(methods()).toEqual(['POST']);
        expect(screen.queryByRole('status')).toBeNull();
        expect(onDisabled).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
    });

    it('online-only sends bounded exact-company POSTs only while visible and does not parallelize a slow provider', async () => {
        let finishFirst!: (value: Response) => void;
        fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { finishFirst = resolve; }));
        fetchMock.mockImplementation(async () => reply({enabled:true,status:'waiting'}));
        render(<BackgroundSyncIndicator companyId="scope-1" onlineOnly onDataReady={vi.fn()} />);
        await settle();
        expect(methods()).toEqual(['POST']);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/background-sync?companyId=scope-1');
        await advance(90_000);
        expect(methods()).toEqual(['POST']);
        expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(false);
        await act(async () => finishFirst(reply({enabled:true,status:'waiting'})));
        await advance(10_000);
        expect(methods()).toEqual(['POST','POST']);
        visibility = 'hidden';
        document.dispatchEvent(new Event('visibilitychange'));
        await advance(5*60_000);
        expect(methods()).toEqual(['POST','POST']);
        visibility = 'visible';
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(methods()).toEqual(['POST','POST','POST']);
        online = false;
        window.dispatchEvent(new Event('offline'));
        await advance(60_000);
        expect(methods()).toEqual(['POST','POST','POST']);
    });

    it('online-only respects server next-check time and does not keep checking protected work early', async () => {
        fetchMock.mockImplementation(async () => reply({enabled:true,status:'waiting',
            nextCheckNotBefore:new Date('2026-12-06T12:00:40Z').toISOString()}));
        render(<BackgroundSyncIndicator companyId="scope-1" onlineOnly onDataReady={vi.fn()} />);
        await settle();
        await advance(39_000);
        expect(methods()).toEqual(['POST']);
        await advance(1_000);
        expect(methods()).toEqual(['POST','POST']);
    });

    it('online-only viewer does not repeatedly attempt to drive pending work', async () => {
        fetchMock.mockImplementation(async () => reply({enabled:true,status:'waiting',onlineDriver:false}));
        render(<BackgroundSyncIndicator companyId="scope-1" onlineOnly onDataReady={vi.fn()} />);
        await settle();
        await advance(60_000);
        expect(methods()).toEqual(['POST']);
        expect(screen.getByRole('status')).toHaveTextContent('Очікуємо оновлення від власника або учасника.');
    });
});
