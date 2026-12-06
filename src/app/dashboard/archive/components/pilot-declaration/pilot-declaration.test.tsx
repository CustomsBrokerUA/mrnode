import React, { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PilotDeclarationDrawer, type PilotDeclarationDrawerProps } from './index';

const syntheticRecord = {
    mrn: 'TEST-DECL-001',
    date: '2026-11-29T13:00:00Z',
    type: 'ІМ 40 АА',
    status: 'Оформлено',
    fullDetailsHref: '/dashboard/archive?view=fixture',
};

function Harness(props: Partial<PilotDeclarationDrawerProps>) {
    const [open, setOpen] = useState(false);
    return <>
        <button type="button" onClick={() => setOpen(true)}>Відкрити запис</button>
        <PilotDeclarationDrawer open={open} onClose={() => setOpen(false)} record={syntheticRecord} {...props} />
    </>;
}

describe('pilot declaration drawer', () => {
    it('opens a labelled modal, locks the document, handles Escape and restores focus', async () => {
        render(<Harness />);
        const opener = screen.getByRole('button', { name: 'Відкрити запис' });
        opener.focus();
        fireEvent.click(opener);
        const modal = await screen.findByRole('dialog', { name: 'TEST-DECL-001' });
        expect(within(modal).getByRole('button', { name: 'Закрити картку декларації' })).toHaveFocus();
        expect(document.body.style.overflow).toBe('hidden');
        fireEvent(modal, new Event('cancel', { cancelable: true }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(document.body.style.overflow).toBe('');
        expect(opener).toHaveFocus();
    });

    it('preserves box positions and exposes authorized graph values by keyboard, including zero', async () => {
        render(<Harness boxes={{ '31': ['Перший рядок', 'Другий рядок'], '47': 0 }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Відкрити запис' }));
        const paper = await screen.findByRole('group', { name: 'Бланк першої сторінки митної декларації' });
        const goods = within(paper).getByRole('button', { name: /Графа 31:/ });
        expect(goods.querySelector('rect')).toHaveAttribute('x', '80');
        expect(goods.querySelector('rect')).toHaveAttribute('y', '490');
        expect(within(paper).getByRole('button', { name: /Графа A:/ })).toHaveTextContent(syntheticRecord.mrn);
        fireEvent.keyDown(goods, { key: 'Enter' });
        const heading = screen.getByRole('heading', { name: /Графа 31 ·/ });
        expect(heading).toHaveFocus();
        expect(screen.getByText('Другий рядок', { selector: 'p' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'До вибору графи' }));
        expect(goods).toHaveFocus();
        fireEvent.change(screen.getByLabelText('Вибрати графу'), { target: { value: '47' } });
        expect(screen.getByText('0', { selector: 'p' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Повні дані' })).toHaveAttribute('href', syntheticRecord.fullDetailsHref);
    });

    it('does not invent values when the received graph data is empty', async () => {
        render(<Harness record={{}} boxes={{ '31': '', '47': null }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Відкрити запис' }));
        expect(await screen.findByRole('dialog', { name: 'Митна декларація' })).toBeInTheDocument();
        expect(screen.getByText('Даних для заповнення бланка ще немає.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Графа 31 · Товари' }));
        expect(screen.getByText('Для цієї графи немає доступних даних.')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Повні дані' })).not.toBeInTheDocument();
    });

    it('preserves the full-details handler during loading without rendering stale boxes', async () => {
        const fullDetails = vi.fn();
        render(<Harness boxes={{ '31': 'Previous record' }} state="loading" onFullDetails={fullDetails} />);
        fireEvent.click(screen.getByRole('button', { name: 'Відкрити запис' }));
        expect(await screen.findByRole('status')).toHaveTextContent('Завантажуємо');
        expect(screen.queryByText('Previous record')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Повні дані' }));
        expect(fullDetails).toHaveBeenCalledOnce();
    });
});
