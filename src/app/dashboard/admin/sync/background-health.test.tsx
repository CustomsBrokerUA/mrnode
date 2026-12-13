// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BackgroundHealth } from './background-health';

const { read, readCompanies, changePause } = vi.hoisted(() => ({ read: vi.fn(), readCompanies: vi.fn(), changePause: vi.fn() }));
vi.mock('@/actions/admin-sync-pause', () => ({ adminSetBackgroundSyncPaused: changePause }));
vi.mock('@/lib/db', () => ({ db: { backgroundSyncState: { findMany: read }, company: { findMany: readCompanies } } }));

it('renders read-only evidence and never selects raw credential, errors or declarations', async () => {
    read.mockResolvedValue([{
        companyId: 'synthetic-id', company: { id: 'fixture', edrpou: '01000001', name: 'Тестова компанія' },
        lastAttemptKind: 'list', lastAttemptResult: 'request-rejected',
        lastAttemptOrigin: 'http', lastAttemptHttpStatus: 400,
        lastAttemptAt: new Date('2026-12-12T05:19:12Z'), lastCompletedAt: null,
        nextRunAt: null, blockedReason: null, credentialVersion: 'SYNTHETIC-DO-NOT-SHOW',
    }]);
    render(await BackgroundHealth({ page: 1, onlyFailures: true }));
    expect(screen.getByText('Тестова компанія')).toBeTruthy();
    expect(screen.getByText('Код HTTP: 400')).toBeTruthy();
    expect(screen.getByText(/07:19/)).toBeTruthy();
    expect(screen.queryByText('SYNTHETIC-DO-NOT-SHOW')).toBeNull();
    expect(screen.queryByText('Текст митниці:')).toBeNull();
    expect(JSON.stringify(read.mock.calls[0][0].select)).not.toMatch(/credential|Token|xmlData/i);
    expect(screen.getByText('Призупинити автосинхронізацію').closest('details')?.open).toBe(false);
    expect(changePause).not.toHaveBeenCalled();
});

it('explains an unlisted initiator without calling the token revoked', async () => {
    read.mockResolvedValue([{
        companyId: 'synthetic-id', company: { id: 'fixture', edrpou: '01000001', name: 'Тест з обліковою карткою' },
        lastAttemptKind: 'list', lastAttemptResult: 'initiator-not-registered',
        lastAttemptOrigin: 'http', lastAttemptHttpStatus: 400,
        lastAttemptAt: new Date('2026-12-12T06:04:18Z'), lastCompletedAt: null,
        nextRunAt: null, blockedReason: null,
    }]);
    render(await BackgroundHealth({ page: 1, onlyFailures: true }));
    expect(screen.getByText(/не знайшла ініціатора запиту/)).toBeTruthy();
    expect(screen.getByText(/Моїй акредитації/)).toBeTruthy();
    expect(screen.getByText(/Указаний ініціатор запиту відсутній/)).toBeTruthy();
    expect(screen.queryByText(/відкликано/)).toBeNull();
});

it('shows resume without starting work or advertising the old schedule', async () => {
    read.mockResolvedValue([{
        companyId: 'synthetic-paused', company: { id: 'fixture', edrpou: '01000001', name: 'Призупинена тестова компанія' },
        lastCompletedAt: null, pausedAt: new Date('2026-12-12T06:04:18Z'),
        nextRunAt: new Date('2035-01-01T03:00:00Z'), blockedReason: null,
    }]);
    render(await BackgroundHealth({ page: 1, onlyFailures: false }));
    expect(screen.getByText(/Автосинхронізацію призупинено/)).toBeTruthy();
    expect(screen.queryByText(/Плановий запуск не раніше/)).toBeNull();
    expect(screen.getByText('Відновити автосинхронізацію').closest('details')?.open).toBe(false);
    expect(changePause).not.toHaveBeenCalled();
});

it('finds a company without sync history and gives it no pause action', async () => {
    readCompanies.mockResolvedValueOnce([{
        id: 'synthetic-no-sync', name: 'ТОВ Без історії', edrpou: '00123456', backgroundSync: null,
    }]);
    render(await BackgroundHealth({ page: 1, onlyFailures: false, query: '  Без історії  ' }));
    expect(screen.getByText('ТОВ Без історії')).toBeTruthy();
    expect(screen.getByText('Код: 00123456')).toBeTruthy();
    expect(screen.getByText('Історії автосинхронізації ще немає.')).toBeTruthy();
    expect(screen.queryByText('Призупинити автосинхронізацію')).toBeNull();
    expect(screen.getByRole('searchbox')).toHaveProperty('value', 'Без історії');
    expect(screen.getByRole('link', { name: 'Лише зі збоями' }).getAttribute('href')).toContain('background=failures&backgroundQuery=');
    expect(screen.getByRole('link', { name: 'Очистити' }).getAttribute('href')).toBe('/dashboard/admin/sync#background-health');
    expect(JSON.stringify(readCompanies.mock.calls.at(-1)?.[0].select)).not.toMatch(/credential|Token|xmlData/i);
});

it('preserves the query and the failures filter when paging and resets page on submit', async () => {
    readCompanies.mockResolvedValueOnce([]);
    render(await BackgroundHealth({ page: 2, onlyFailures: true, query: '0012' }));
    expect(screen.getByText('За цим пошуком збоїв не знайдено.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Попередня' }).getAttribute('href')).toBe('/dashboard/admin/sync?background=failures&backgroundQuery=0012#background-health');
    const form = screen.getByRole('searchbox').closest('form')!;
    expect(form.querySelector('input[name="background"]')).toHaveProperty('value', 'failures');
    expect(form.querySelector('input[name="backgroundPage"]')).toBeNull();
});
