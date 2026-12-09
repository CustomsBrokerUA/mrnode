// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState, type ComponentProps } from 'react';
import MobileFilters from './mobile-filters';
import { getArchiveAutocompleteSuggestions } from '@/actions/declarations';

vi.mock('@/actions/declarations', () => ({ getArchiveAutocompleteSuggestions: vi.fn() }));
const suggest = vi.mocked(getArchiveAutocompleteSuggestions);
const initial: ComponentProps<typeof MobileFilters>['values'] = {
    dateFrom: '', dateTo: '', declarationType: '', customsOffice: '', consignor: '', consignee: '',
    representative: '', carrier: '', bank: '', contractHolder: '', hsCode: '',
};

function Setup() {
    const [values, setValues] = useState(initial);
    const [open, setOpen] = useState(true);
    return <main>{open && <MobileFilters values={values}
        onChange={(key, value) => setValues(current => ({ ...current, [key]: value }))}
        onClear={() => setValues(initial)} onClose={() => setOpen(false)} />}</main>;
}

beforeEach(() => { suggest.mockReset().mockResolvedValue([]); });
afterEach(cleanup);

it('keeps the calendar and presents all archive controls except currency', () => {
    render(<Setup />);
    expect(screen.getByLabelText('Дата від')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Дата до')).toHaveAttribute('type', 'date');
    expect(screen.queryByText('Валюта')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Додаткові фільтри' }));
    for (const name of ['Митниця', 'Тип МД', 'Відправник', 'Отримувач', 'Декларант / представник',
        'Перевізник', 'Банк', 'Контрактотримач', 'Код УКТЗЕД']) {
        expect(screen.getByRole('button', { name: name + ' Усі' })).toBeInTheDocument();
    }
});

it('opens the available types without typing and preserves multiple selections', async () => {
    suggest.mockResolvedValue(['ІМ 40 АА', 'ЕК 10 АА']);
    render(<Setup />);
    fireEvent.click(screen.getByRole('button', { name: 'Тип МД Усі' }));
    fireEvent.click(await screen.findByRole('button', { name: 'ІМ 40 АА' }));
    fireEvent.click(await screen.findByRole('button', { name: 'ЕК 10 АА' }));
    expect(screen.getByRole('button', { name: 'Тип МД ІМ 40 АА, ЕК 10 АА' })).toBeInTheDocument();
    expect(suggest).toHaveBeenCalledWith('declarationType', '', initial, undefined, 20, true);
});

it('searches independently of the selected archive filter and discards stale replies', async () => {
    let finishInitial: (options: string[]) => void = () => {};
    suggest.mockImplementation(async (field, token) => {
        expect(field).toBe('consignor');
        if (!token) return new Promise(resolve => { finishInitial = resolve; });
        return ['ТОВ «Навчальний центр»'];
    });
    render(<Setup />);
    fireEvent.click(screen.getByRole('button', { name: 'Відправник Усі' }));
    await vi.waitFor(() => expect(suggest).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'нАв' } });
    const option = await screen.findByRole('button', { name: 'ТОВ «Навчальний центр»' });
    finishInitial(['Стара підказка']);
    fireEvent.click(option);
    expect(screen.getByRole('button', { name: 'Відправник ТОВ «Навчальний центр»' })).toBeInTheDocument();
    expect(screen.queryByText('Стара підказка')).not.toBeInTheDocument();
    expect(suggest).toHaveBeenLastCalledWith('consignor', 'нАв', initial, undefined, 20, true);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Скинути' }));
    expect(screen.getByRole('button', { name: 'Відправник Усі' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveStyle({ overflow: 'hidden' });
    fireEvent.click(screen.getByRole('button', { name: 'Готово' }));
    expect(screen.getByRole('main').style.overflow).toBe('');
});

it('uses the same scoped lists inline on PC and keeps currency', async () => {
    suggest.mockImplementation(async (field, query) =>
        field === 'declarationType' ? ['ІМ 40 АА', 'ЕК 10 АА'] :
            field === 'consignor' && query === 'нАв' ? ['ТОВ «Навчальний центр»'] : []);
    function Desktop() {
        const [values, setValues] = useState(initial);
        const [currency, setCurrency] = useState('all');
        return <main><MobileFilters values={values} companyIds={['synthetic-company']}
            desktopCurrency={{ value: currency, onChange: setCurrency }}
            onChange={(key, value) => setValues(prev => ({ ...prev, [key]: value }))}
            onClear={() => { setValues(initial); setCurrency('all'); }} /></main>;
    }
    render(<Desktop />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('main').style.overflow).toBe('');
    fireEvent.change(screen.getByLabelText('Валюта'), { target: { value: 'EUR' } });
    fireEvent.click(screen.getByRole('button', { name: 'Тип МД Усі' }));
    fireEvent.click(await screen.findByRole('button', { name: 'ІМ 40 АА' }));
    fireEvent.click(screen.getByRole('button', { name: 'ЕК 10 АА' }));
    fireEvent.click(screen.getByRole('button', { name: 'Відправник Усі' }));
    const search = screen.getByRole('searchbox', { name: 'Пошук: Відправник' });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: 'нАв' } });
    fireEvent.click(await screen.findByRole('button', { name: 'ТОВ «Навчальний центр»' }));
    expect(screen.getByRole('button', { name: 'Відправник ТОВ «Навчальний центр»' })).toHaveFocus();
    expect(suggest).toHaveBeenCalledWith('consignor', 'нАв', expect.objectContaining({
        declarationType: 'ІМ 40 АА, ЕК 10 АА', consignor: '', currency: 'EUR',
    }), ['synthetic-company'], 20, true);
    fireEvent.click(screen.getByRole('button', { name: 'Скинути всі' }));
    expect(screen.getByLabelText('Валюта')).toHaveValue('all');
});
