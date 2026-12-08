import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import DeclarationDetailsClient from './page-client';

vi.mock('next/navigation', () => ({ useRouter: () => ({ back: vi.fn() }), usePathname: () => '/dashboard/archive/declaration-demo' }));
vi.mock('@/lib/nbu-api', () => ({ getUSDExchangeRateForDate: vi.fn(async () => 40) }));
vi.mock('@/components/declaration-comments', () => ({ default: () => <p>Коментарі тесту</p> }));

const longer = 'Довгий опис другого товару. '.repeat(150) + 'Закінчення опису';
const fixture = {
    id: 'declaration-demo', customsId: null, mrn: 'MRN-SYNTHETIC', status: 'CLEARED', date: new Date('2026-11-29T00:00:00Z'),
    xmlData: `<ccd><MRN>MRN-SYNTHETIC</MRN><ccd_22_date>20261129</ccd_22_date><ccd_01_01>ІМ</ccd_01_01>
        <ccd_goods><ccd_32_01>1</ccd_32_01><ccd_31_01>Перший товар</ccd_31_01><ccd_33_01>4901990000</ccd_33_01><ccd_35_01>130</ccd_35_01><ccd_38_01>100</ccd_38_01><ccd_45_01>8000</ccd_45_01></ccd_goods>
        <ccd_goods><ccd_32_01>8</ccd_32_01><ccd_31_01>${longer}</ccd_31_01><ccd_33_01>4819200000</ccd_33_01><ccd_35_01>280</ccd_35_01><ccd_38_01>200</ccd_38_01><ccd_45_01>24000</ccd_45_01><ccd_inv_pos><ccd_inv_pos>1</ccd_inv_pos><ccd_inv_name>Рядок інвойсу 8</ccd_inv_name></ccd_inv_pos></ccd_goods>
    </ccd>`,
};

describe('details pilot entry point', () => {
    it('links goods switching, exact customs unit cost and the existing electronic invoice, without replacing the current data tabs', async () => {
        render(<DeclarationDetailsClient formPilot pdfPilot declaration={fixture} />);
        const paper = screen.getByRole('group', { name: 'Бланк першої сторінки митної декларації' });
        expect(await within(paper).findByText('2,0000')).toBeInTheDocument();
        expect(paper).toHaveAttribute('data-layout','customs-print');
        expect(paper).toHaveTextContent(fixture.mrn);
        expect(screen.getByRole('button', { name: 'Електронний інвойс', exact: true })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Наступний товар' }));
        expect(within(paper).getByText('3,0000')).toBeInTheDocument();
        expect(paper).toHaveTextContent('4819200000');
        expect(paper).not.toHaveTextContent('4901990000');
        expect(screen.getAllByRole('group', { name: 'Бланк першої сторінки митної декларації' })).toHaveLength(1);
        fireEvent.click(within(paper).getByRole('button', { name: /Графа 31:/ }));
        const panel = within(screen.getByRole('dialog', { name: /Графа 31/ }));
        expect(panel.getByText(/Закінчення опису/, { selector: 'p' })).toBeInTheDocument();
        expect(panel.getByText('Товар №8')).toBeInTheDocument();
        fireEvent.click(panel.getByRole('button', { name: 'Електронний інвойс', exact: true }));
        expect(await screen.findByText('Специфікація товару №8')).toBeInTheDocument();
        expect(screen.getByText('Рядок інвойсу 8')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ТАБЛИЦЯ ГРАФ' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ІСТОРІЯ СТАТУСІВ' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'JSON (DEBUG)' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'XML' })).toBeInTheDocument();
        expect(screen.getByText('Коментарі тесту')).toBeInTheDocument();
    });
});
