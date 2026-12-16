import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { DEFAULT_STATS_SETTINGS } from '../../constants';
import StatisticsSettingsModal from './statistics-settings-modal';

function fixture() {
    const onClose = vi.fn();
    const onLoad = vi.fn(async () => ({ ok: true as const }));
    const onSettingsChange = vi.fn().mockResolvedValue({ ok: true });
    render(<StatisticsSettingsModal isOpen isReady isPersistent isLoading={false}
        statsSettings={DEFAULT_STATS_SETTINGS} onClose={onClose} onLoad={onLoad} onSettingsChange={onSettingsChange} />);
    return { onClose, onSettingsChange };
}

it('saves a set of personal display choices once after confirmation', async () => {
    const { onClose, onSettingsChange } = fixture();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Всього декларацій' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Топ-10 відправників' }));
    expect(onSettingsChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSettingsChange).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_STATS_SETTINGS, total: false, topConsignors: true });
});

it('cancels without saving and does not close on a failed save', async () => {
    const { onClose, onSettingsChange } = fixture();
    onSettingsChange.mockResolvedValueOnce({ ok: false, error: 'Не збережено' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Всього декларацій' }));
    fireEvent.click(screen.getByRole('button', { name: 'Зберегти' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Не збережено');
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Скасувати' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSettingsChange).toHaveBeenCalledOnce();
});
