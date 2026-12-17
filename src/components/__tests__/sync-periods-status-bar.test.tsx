import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import SyncPeriodsStatusBar from '@/components/sync-periods-status-bar';

const { periods } = vi.hoisted(() => ({ periods: vi.fn() }));
vi.mock('@/actions/declarations', () => ({ getPeriodsLoadingStatus: periods }));

it('loads and refreshes periods only for the selected company, and clears denied results', async () => {
    const start = new Date('2026-01-01'), end = new Date('2026-01-07');
    periods.mockReset().mockResolvedValueOnce({ success: true, periodDays: 7, periods: [{ start, end, count: 5, fullDataCount: 5, status: 'full' }] });
    const { rerender } = render(<SyncPeriodsStatusBar companyId="other" revision={0} />);
    expect(await screen.findByText('Статус завантаження періодів')).toBeVisible();
    expect(periods).toHaveBeenCalledExactlyOnceWith(7, 'other');
    periods.mockResolvedValueOnce({ success: true, periodDays: 30, periods: [] });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '30' } });
    expect(await screen.findByText('Статус завантаження періодів')).toBeVisible();
    expect(periods).toHaveBeenLastCalledWith(30, 'other');
    periods.mockResolvedValueOnce({ error: 'Доступ відкликано' });
    rerender(<SyncPeriodsStatusBar companyId="other" revision={1} />);
    expect(await screen.findByRole('status')).toHaveTextContent(/недоступний/);
    expect(periods).toHaveBeenLastCalledWith(30, 'other');
    expect(screen.queryByText('Статус завантаження періодів')).not.toBeInTheDocument();
    periods.mockResolvedValueOnce({ success: true, periodDays: 30, periods: [] });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(await screen.findByText('Статус завантаження періодів')).toBeVisible();
    expect(periods).toHaveBeenLastCalledWith(30, 'other');
    periods.mockResolvedValueOnce({ success: true, periodDays: 30, periods: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Оновити' }));
    expect(await screen.findByText('Статус завантаження періодів')).toBeVisible();
    expect(periods).toHaveBeenCalledTimes(5);
});
