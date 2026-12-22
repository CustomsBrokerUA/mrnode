import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegistryView } from '@/lib/admin-database-backup/control-registry';

const deps = vi.hoisted(() => ({
    owner: vi.fn(), read: vi.fn(),
    notFound: vi.fn(() => { throw new Error('NOT_FOUND'); }),
}));
vi.mock('next/navigation', () => ({ notFound: deps.notFound }));
vi.mock('@/lib/admin-database-backup/owner-access', () => ({ currentDatabaseBackupOwner: deps.owner }));
vi.mock('@/lib/admin-database-backup/inventory-access', () => ({ readDatabaseBackupInventory: deps.read }));
vi.mock('@/lib/admin-database-backup/runtime-restore-status',()=>({readRuntimeRestoreStatus:vi.fn()}));

import DatabaseBackupPage from './page';
import { DatabaseBackupScreen } from './screen';

const inventory: RegistryView = {
    revision: 1,
    catalog: { revision: 1, activeDatabaseId: 'primary', entries: [
        { id: 'primary', label: 'Основна база', state: 'active', managed: true, retentionHold: false, revision: 1 },
        { id: 'restore', label: 'Копія за 18 грудня', state: 'restored', managed: true, retentionHold: true, revision: 1 },
    ] },
    operation: null,
};

describe('backup cabinet and inventory', () => {
    beforeEach(() => { vi.clearAllMocks(); });
    it('does not query the control registry without the exact owner session', async () => {
        deps.owner.mockResolvedValue(null);
        await expect(DatabaseBackupPage()).rejects.toThrow('NOT_FOUND');
        expect(deps.read).not.toHaveBeenCalled();
    });
    it('shows the owner the independent inventory and identifies both databases', async () => {
        deps.owner.mockResolvedValue({ id: 'owner', email: 'owner@example.invalid', sessionVersion: 5 });
        deps.read.mockResolvedValue({ status: 'ready', inventory });
        render(await DatabaseBackupPage());
        expect(deps.read).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('link', { name: 'До адмінпанелі' }).getAttribute('href')).toBe('/dashboard/admin');
        expect(screen.getByRole('heading', { name: 'Основна база' })).toBeTruthy();
        expect(screen.getByRole('heading', { name: 'Копія за 18 грудня' })).toBeTruthy();
        expect(screen.getByText('Робоча за реєстром')).toBeTruthy();
        expect(screen.getByText('Збережено для можливого повернення.')).toBeTruthy();
    });
    it('is read-only, with a disclosure for the restored copy and no mutation controls', () => {
        const result = render(<DatabaseBackupScreen inventory={inventory} />);
        const summary = screen.getByText('Що станеться при перемиканні');
        fireEvent.click(summary);
        expect(summary.closest('details')?.textContent).toContain('Нові записи між базами автоматично не переносяться');
        expect(result.container.querySelectorAll('button,form,input')).toHaveLength(0);
        expect(screen.getAllByText('Що станеться при перемиканні')).toHaveLength(1);
    });
    it('does not invent databases when the registry cannot be verified', async () => {
        deps.owner.mockResolvedValue({ id: 'owner', email: 'owner@example.invalid', sessionVersion: 5 });
        deps.read.mockResolvedValue({ status: 'unavailable' });
        render(await DatabaseBackupPage());
        expect(screen.getByText(/Не вдалося підтвердити перелік баз/)).toBeTruthy();
        expect(screen.queryByRole('heading', { name: 'Основна база' })).toBeNull();
    });
    it('shows a recovery warning without claiming the switch is complete', () => {
        render(<DatabaseBackupScreen inventory={{ ...inventory, operation: {
            id: 'synthetic', state: { phase: 'needs-recovery', activeId: 'restore', originalId: 'primary',
                targetId: 'restore', revision: 2, expectedWorkerCount: 1 },
        } }} />);
        expect(screen.getByText('Потрібна перевірка перед відновленням')).toBeTruthy();
        expect(screen.getByText(/Наступне перемикання заблоковане/)).toBeTruthy();
        expect(screen.queryByText('Перемикання завершено')).toBeNull();
    });
});

it('hides new restore when pending or unverified, and shows safe next step',()=>{
    const intent={catalogRevision:1,prepareEnabled:true};
    const result=render(<DatabaseBackupScreen inventory={inventory} uploadIntent={intent} restoreStatus="plan-issued"/>);
    expect(screen.getByText(/Тимчасовий план видано/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Перевірити файл копії'})).toBeNull();
    result.rerender(<DatabaseBackupScreen inventory={inventory} uploadIntent={intent} restoreStatus="unavailable"/>);
    expect(screen.getByText(/Стан відновлення не підтверджено/)).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Перевірити файл копії'})).toBeNull();
    result.rerender(<DatabaseBackupScreen inventory={inventory} uploadIntent={intent} restoreStatus="idle"/>);
    expect(screen.getByRole('button',{name:'Перевірити файл копії'})).toBeTruthy();
});
