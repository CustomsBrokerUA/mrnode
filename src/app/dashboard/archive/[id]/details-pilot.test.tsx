import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { getUSDExchangeRateForDate } from '@/lib/nbu-api';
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
    it('separates the declaration workspace views from technical formats while retaining the selected view and PDF', async () => {
        await act(async () => { render(<DeclarationDetailsClient formPilot pdfPilot declaration={fixture} />); });
        expect(screen.getByRole('heading', { name: 'Бланк МД' })).toBeInTheDocument();
        const views = within(screen.getByRole('group', { name: 'Перегляд декларації' }));
        const technical = within(screen.getByRole('group', { name: 'Технічні формати' }));
        expect(views.getByRole('button', { name: 'Бланк МД' })).toHaveAttribute('aria-pressed', 'true');
        expect(views.getByRole('button', { name: 'ТАБЛИЦЯ ГРАФ' })).toBeInTheDocument();
        expect(views.getByRole('button', { name: 'ІСТОРІЯ СТАТУСІВ' })).toBeInTheDocument();
        expect(technical.getByRole('button', { name: 'XML' })).toBeInTheDocument();
        expect(technical.getByRole('button', { name: 'JSON (DEBUG)' })).toBeInTheDocument();
        fireEvent.click(views.getByRole('button', { name: 'ІСТОРІЯ СТАТУСІВ' }));
        expect(views.getByRole('button', { name: 'ІСТОРІЯ СТАТУСІВ' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('heading', { name: 'Митна декларація' })).toBeInTheDocument();
        expect(views.getByRole('button', { name: 'Бланк МД' })).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(technical.getByRole('button', { name: 'XML' }));
        expect(technical.getByRole('button', { name: 'XML' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByText('Вихідний XML')).toBeInTheDocument();
        expect(document.querySelector('pre')?.textContent).toBe(fixture.xmlData);
        fireEvent.click(technical.getByRole('button', { name: 'JSON (DEBUG)' }));
        expect(screen.getByText('Парсинг JSON (Debug)')).toBeInTheDocument();
        expect(document.querySelector('pre')).toHaveAttribute('tabindex', '0');
        expect(screen.getByRole('button', { name: 'Завантажити PDF' })).toBeInTheDocument();
        expect(screen.getByText('Коментарі тесту')).toBeInTheDocument();
    });
    it('keeps the reserve details entry without the modern view groups', async () => {
        await act(async () => { render(<DeclarationDetailsClient declaration={fixture} />); });
        expect(screen.queryByRole('group', { name: 'Перегляд декларації' })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ТАБЛИЦЯ ГРАФ' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('links goods switching, exact customs unit cost and the existing electronic invoice, without replacing the current data tabs', async () => {
        render(<DeclarationDetailsClient formPilot pdfPilot declaration={fixture} />);
        const paper = screen.getByRole('group', { name: 'Бланк першої сторінки митної декларації' });
        expect(await within(paper).findByText('2,0000')).toBeInTheDocument();
        expect(paper).toHaveAttribute('data-layout','customs-print');
        expect(paper).toHaveTextContent(fixture.mrn);
        expect(screen.getByRole('button', { name: 'Електронний інвойс' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Наступний товар' }));
        expect(within(paper).getByText('3,0000')).toBeInTheDocument();
        expect(paper).toHaveTextContent('4819200000');
        expect(paper).not.toHaveTextContent('4901990000');
        expect(screen.getAllByRole('group', { name: 'Бланк першої сторінки митної декларації' })).toHaveLength(1);
        fireEvent.click(within(paper).getByRole('button', { name: /Графа 31:/ }));
        const panel = within(screen.getByRole('dialog', { name: /Графа 31/ }));
        expect(panel.getByText(/Закінчення опису/, { selector: 'p' })).toBeInTheDocument();
        expect(panel.getByText('Товар №8')).toBeInTheDocument();
        fireEvent.click(panel.getByRole('button', { name: 'Електронний інвойс' }));
        expect(await screen.findByText('Специфікація товару №8')).toBeInTheDocument();
        expect(screen.getByText('Рядок інвойсу 8')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ТАБЛИЦЯ ГРАФ' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'ІСТОРІЯ СТАТУСІВ' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'JSON (DEBUG)' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'XML' })).toBeInTheDocument();
        expect(screen.getByText('Коментарі тесту')).toBeInTheDocument();
    });
    it('uses the recorded rate date on the ordinary details page too', async () => {
        vi.mocked(getUSDExchangeRateForDate).mockClear();
        const xmlData = JSON.stringify({
            data60_1: { ccd: { ccd_22_date: '20261129' } },
            data61_1: fixture.xmlData.replace('20261129', '20261130'),
        });
        await act(async () => { render(<DeclarationDetailsClient declaration={{ ...fixture, xmlData }} />); });
        expect(getUSDExchangeRateForDate).toHaveBeenCalledExactlyOnceWith('20261129', { fallbackToCurrent: false });
    });

    it('shows distinct Customs registration and completion from pr_date, not server reception', async () => {
        const proc = (n: number, label: string, local: string, server = local) =>
            `<ccd_proc><pr_code>${n}</pr_code><proc_name>${label}</proc_name><pr_date>${local}</pr_date><pr_srv_date>${server}</pr_srv_date></ccd_proc>`;
        const xmlData = fixture.xmlData.replace('</ccd>', [
            '<ccd_registered>20261209T102557</ccd_registered>',
            proc(12, 'Реєстрація митної декларації', '20261209T100206'),
            proc(4, 'Перевірка правильності нарахування митних платежів', '20261209T102136'),
            proc(5, 'Завершення митного оформлення', '20261209T102557', '20261209T102558'),
            '</ccd>',
        ].join(''));
        await act(async () => {render(<DeclarationDetailsClient formPilot pdfPilot declaration={{ ...fixture, xmlData }} />);});
        const times = within(screen.getByLabelText('Час подій митниці за Києвом'));
        expect(times.getByText('Зареєстровано')).toBeInTheDocument();
        expect(times.getByText('Оформлено')).toBeInTheDocument();
        expect(times.getByText('09.12.2026 10:02:06')).toBeInTheDocument();
        expect(times.getByText('09.12.2026 10:25:57')).toBeInTheDocument();
        expect(times.queryByText(/10:25:58|12:25:57|10:21:36/)).not.toBeInTheDocument();
    });
    it('shows the full projected graph 50 when the export driver overflows the paper cell', async () => {
        const driver = 'Тестовий Водій Паспорт UA № TEST000';
        const xmlData = fixture.xmlData.replace('<ccd_01_01>ІМ</ccd_01_01>', `<ccd_01_01>ЕК</ccd_01_01>
            <ccd_clients><ccd_cl_gr>50</ccd_cl_gr><ccd_cl_cnt>UA</ccd_cl_cnt><ccd_cl_code>00002222</ccd_cl_code>
            <ccd_cl_name>ТЕСТОВИЙ ПЕРЕВІЗНИК</ccd_cl_name><ccd_cl_adr>${'Довга адреса перевізника, '.repeat(12)}</ccd_cl_adr>
            <ccd_cl_uori>UA10000002222</ccd_cl_uori><ccd_cl_tel>+380000000000</ccd_cl_tel></ccd_clients>
            <ccd_int_obl><ccd_obl_subj>5</ccd_obl_subj><ccd_obl_cnt>UA</ccd_obl_cnt><ccd_obl_surname>Тестовий</ccd_obl_surname>
            <ccd_obl_name>Водій</ccd_obl_name><ccd_obl_pas_num>TEST000</ccd_obl_pas_num></ccd_int_obl>
            <ccd_int_obl><ccd_obl_subj>2</ccd_obl_subj><ccd_obl_pas_num>OTHER</ccd_obl_pas_num></ccd_int_obl>`);
        render(<DeclarationDetailsClient formPilot pdfPilot declaration={{ ...fixture, xmlData }} />);
        const paper = screen.getByRole('group', { name: 'Бланк першої сторінки митної декларації' });
        expect(paper).not.toHaveTextContent('TEST000');
        fireEvent.click(within(paper).getByRole('button', { name: /Графа 50:/ }));
        const dialog = within(await screen.findByRole('dialog', { name: /Графа 50/ }));
        expect(dialog.getByText(driver)).toBeInTheDocument();
        expect(dialog.getByText('ТЕСТОВИЙ ПЕРЕВІЗНИК')).toBeInTheDocument();
        expect(dialog.getByText('+380000000000')).toBeInTheDocument();
        expect(dialog.queryByText(/OTHER/)).not.toBeInTheDocument();
    });

});
