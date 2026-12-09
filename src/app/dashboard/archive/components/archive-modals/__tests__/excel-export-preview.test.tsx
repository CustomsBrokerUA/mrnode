import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ExcelExportPreview from '../excel-export-preview';

beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function start(counts: { found: number; ready: number; skipped: number }) {
    vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => counts } as Response);
    const onDownload = vi.fn();
    const onClose = vi.fn();
    render(<ExcelExportPreview query="dateFrom=2026-11-01&currency=USD" onClose={onClose} onDownload={onDownload} />);
    return { onDownload, onClose };
}

it('does not mention omissions when all the selected declarations have details', async () => {
    const { onDownload } = start({ found: 4, ready: 4, skipped: 0 });
    const download = await screen.findByRole('button', { name: 'Завантажити XLSX' });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('dateFrom=2026-11-01&currency=USD&preview=1'), expect.anything());
    expect(screen.getByText('Період: з 01.11.2026')).toBeVisible();
    expect(screen.getByText('Валюта: USD')).toBeVisible();
    expect(screen.queryByText(/без доступних деталей|буде пропущено|МД знайдено/i)).not.toBeInTheDocument();
    fireEvent.click(download);
    expect(onDownload).toHaveBeenCalledOnce();
});

it('shows the real number of omissions only when details are unavailable', async () => {
    start({ found: 5, ready: 3, skipped: 2 });
    expect(await screen.findByText(/МД без доступних деталей: 2/)).toBeVisible();
    expect(screen.getByText('МД знайдено')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Завантажити XLSX' })).toBeVisible();
});

it('does not offer a download when no data matches', async () => {
    const { onClose } = start({ found: 0, ready: 0, skipped: 0 });
    expect(await screen.findByText(/Нічого не знайдено/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Завантажити XLSX' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'До архіву' }));
    expect(onClose).toHaveBeenCalledOnce();
});

it('does not offer an empty file when every selected declaration lacks details', async () => {
    start({ found: 2, ready: 0, skipped: 2 });
    expect(await screen.findByText(/МД без доступних деталей: 2/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Завантажити XLSX' })).not.toBeInTheDocument();
});
