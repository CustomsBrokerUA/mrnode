import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeclarationPaper } from './index';
import { projectDeclarationPdf } from '@/lib/declaration-pdf/model';
import { sampleXml } from '@/lib/declaration-pdf/fixture.testdata';

vi.mock('next/navigation', () => ({ usePathname: () => '/dashboard/archive/demo-one' }));

const control = {
    items: [{ number: 1, label: 'A' }, { number: 5, label: 'B' }],
    activeItem: 1, selectItem: vi.fn(), description: 'Довгий опис товару Б',
    openInvoice: vi.fn(), usdPerKg: 2, rateLoading: false, openGoods: vi.fn(),
    openPayments: vi.fn(), openCustomsOffice: vi.fn(),
};
const boxes = { A: 'DEMO-XYZ', '31': 'Опис', '47': 'Податок товару Б', '18': 'Транспорт ДЕМО' };

describe('pilot mobile graph sheet', () => {
    it('shows current-item values, keeps the exact inner position and retains the selected outline', async () => {
        render(<main style={{ overflow: 'auto' }}><DeclarationPaper boxes={boxes} controls={control} mobileGraphSheet /></main>);
        const main = screen.getByRole('main');
        const graph = screen.getByRole('button', { name: /Графа 47:/ });
        main.scrollTop = 215;
        main.scrollLeft = 11;
        fireEvent.keyDown(graph, { key: 'Enter' });
        const sheet = screen.getByRole('dialog', { name: /Графа 47/ });
        expect(within(sheet).getByText('Товар №5')).toBeInTheDocument();
        expect(within(sheet).getByText('Податок товару Б')).toBeInTheDocument();
        expect(main.style.overflow).toBe('hidden');
        main.scrollTop = 15;
        main.scrollLeft = 0;
        fireEvent.click(within(sheet).getByRole('button', { name: 'До бланка' }));
        await waitFor(() => {
            expect(main.scrollTop).toBe(215);
            expect(main.scrollLeft).toBe(11);
            expect(graph).toHaveFocus();
        });
        expect(main.style.overflow).toBe('auto');
        expect(graph).toHaveAttribute('aria-pressed', 'true');
        expect(control.selectItem).not.toHaveBeenCalled();
    });

    it('shows full description for box 31 and no item badge for a declaration-wide graph', async () => {
        render(<main><DeclarationPaper boxes={boxes} controls={control} mobileGraphSheet /></main>);
        fireEvent.click(screen.getByRole('button', { name: /Графа 31:/ }));
        const g31 = screen.getByRole('dialog', { name: /Графа 31/ });
        expect(within(g31).getByText(control.description)).toBeInTheDocument();
        fireEvent(g31, new Event('cancel', { cancelable: true }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Графа 18:/ }));
        const g18 = screen.getByRole('dialog', { name: /Графа 18/ });
        expect(within(g18).getByText('Транспорт ДЕМО')).toBeInTheDocument();
        expect(within(g18).queryByText(/Товар №/)).not.toBeInTheDocument();
    });


    it('keeps the PDF-layout sheet mounted and opens a modal even on desktop', async () => {
        const data = projectDeclarationPdf(JSON.stringify({ data61_1: sampleXml }), null)!;
        const good = data.goods[1];
        const printFace = { data, good };
        render(<main style={{ overflow: 'auto' }}><DeclarationPaper boxes={boxes} controls={control} printFace={printFace} /></main>);
        const main = screen.getByRole('main');
        const paper = screen.getByRole('group', { name: /Бланк першої/ });
        const graph = within(paper).getByRole('button', { name: /Графа 44:/ });
        main.scrollTop = 432;
        fireEvent.click(graph);
        const detail = screen.getByRole('dialog', { name: /Графа 44/ });
        expect(within(detail).getByText(/TEST-INVOICE-2/)).toBeInTheDocument();
        expect(within(detail).queryByText(/TEST-INVOICE-1/)).not.toBeInTheDocument();
        expect(main.scrollTop).toBe(432);
        expect(paper.isConnected).toBe(true);
        fireEvent(detail, new Event('cancel', { cancelable: true }));
        await waitFor(() => expect(graph).toHaveFocus());
        expect(main.scrollTop).toBe(432);
        expect(paper.isConnected).toBe(true);
    });

    it('preserves the mobile print position from before native SVG pointer focus', async () => {
        const data = projectDeclarationPdf(JSON.stringify({ data61_1: sampleXml }), null)!;
        render(<main style={{ overflow: 'auto' }}><DeclarationPaper boxes={boxes} controls={control}
            mobileGraphSheet printFace={{ data, good: data.goods[1] }} /></main>);
        const main = screen.getByRole('main');
        const graph = screen.getByRole('button', { name: /Графа 31:/ });
        const rect = graph.querySelector('rect')!;
        main.scrollTop = 30;
        main.scrollLeft = 8;
        fireEvent(rect, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
        expect(fireEvent.mouseDown(rect, { button: 0 })).toBe(false);
        // Browser default focus can scroll the SVG into view before React gets click.
        main.scrollTop = 337;
        main.scrollLeft = 0;
        fireEvent.click(rect, { detail: 1 });
        const sheet = screen.getByRole('dialog', { name: /Графа 31/ });
        expect(main.scrollTop).toBe(30);
        expect(main.scrollLeft).toBe(8);
        expect(within(sheet).getByRole('button', { name: 'Закрити панель' })).toHaveFocus();
        fireEvent.click(within(sheet).getByRole('button', { name: 'До бланка' }));
        await waitFor(() => expect(graph).toHaveFocus());
        expect(main.scrollTop).toBe(30);
        expect(main.scrollLeft).toBe(8);
    });

    it('does not alter desktop selection behavior', () => {
        render(<main><DeclarationPaper boxes={boxes} controls={control} /></main>);
        fireEvent.click(screen.getByRole('button', { name: /Графа 47:/ }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: /Графа 47/ })).toHaveFocus();
    });
});
