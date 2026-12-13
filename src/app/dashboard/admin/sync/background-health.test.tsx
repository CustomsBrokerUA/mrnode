// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BackgroundHealth } from './background-health';

const { read, changePause } = vi.hoisted(() => ({ read: vi.fn(), changePause: vi.fn() }));
vi.mock('@/actions/admin-sync-pause', () => ({ adminSetBackgroundSyncPaused: changePause }));
vi.mock('@/lib/db', () => ({ db: { backgroundSyncState: { findMany: read } } }));

it('renders read-only evidence and never selects raw credential, errors or declarations', async () => {
    read.mockResolvedValue([{
        companyId: 'synthetic-id', company: { name: 'Тестова компанія' },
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
        companyId: 'synthetic-id', company: { name: 'Тест з обліковою карткою' },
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
        companyId: 'synthetic-paused', company: { name: 'Призупинена тестова компанія' },
        lastCompletedAt: null, pausedAt: new Date('2026-12-12T06:04:18Z'),
        nextRunAt: new Date('2035-01-01T03:00:00Z'), blockedReason: null,
    }]);
    render(await BackgroundHealth({ page: 1, onlyFailures: false }));
    expect(screen.getByText(/Автосинхронізацію призупинено/)).toBeTruthy();
    expect(screen.queryByText(/Плановий запуск не раніше/)).toBeNull();
    expect(screen.getByText('Відновити автосинхронізацію').closest('details')?.open).toBe(false);
    expect(changePause).not.toHaveBeenCalled();
});
