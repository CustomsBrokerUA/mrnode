import React from 'react';
import { render,screen,fireEvent,within } from '@testing-library/react';
import { describe,it,expect,vi } from 'vitest';
import ArchiveActionsSheet from './archive-actions-sheet';
vi.mock('next/navigation',()=>({usePathname:()=>'/dashboard/archive'}));

describe('mobile archive action sheet',()=>{
    function setup(overrides:Partial<React.ComponentProps<typeof ArchiveActionsSheet>>={}) {
        const callbacks={onClose:vi.fn(),onViewMode:vi.fn(),onSort:vi.fn(),onGroup:vi.fn(),onExport:vi.fn(),onPeriodDelete:vi.fn(),onSelectedDelete:vi.fn()};
        render(<ArchiveActionsSheet open viewMode="table" sortColumn="registeredDate" sortDirection="desc"
            groupByDate={false} exportDisabled={false} periodDisabled={true} selectedCount={2} selectedDeleteDisabled={true}
            {...callbacks} {...overrides}/>);
        return callbacks;
    }
    it('keeps view, grouping, sort and export available without enabling denied deletion',()=>{
        const cb=setup();const dlg=screen.getByRole('dialog',{name:'Дії архіву'});
        expect(within(dlg).getByRole('button',{name:'Таблиця'})).toHaveAttribute('aria-pressed','true');
        fireEvent.click(within(dlg).getByRole('button',{name:'Картки'}));expect(cb.onViewMode).toHaveBeenCalledWith('cards');
        fireEvent.change(within(dlg).getByRole('combobox',{name:'Поле сортування'}),{target:{value:'invoiceValue'}});expect(cb.onSort).toHaveBeenCalledWith('invoiceValue');
        fireEvent.click(within(dlg).getByRole('button',{name:'Групувати по датах'}));expect(cb.onGroup).toHaveBeenCalledOnce();
        expect(within(dlg).getByRole('button',{name:'Видалити за період'})).toBeDisabled();
        expect(within(dlg).getByRole('button',{name:'Видалити вибрані (2)'})).toBeDisabled();
        fireEvent.click(within(dlg).getByRole('button',{name:'Видалити вибрані (2)'}));expect(cb.onSelectedDelete).not.toHaveBeenCalled();
        fireEvent.click(within(dlg).getByRole('button',{name:'Експорт в Excel'}));expect(cb.onExport).toHaveBeenCalledOnce();expect(cb.onClose).toHaveBeenCalledOnce();
        expect(within(dlg).getByRole('link',{name:'Колонки Excel (нова вкладка)'})).toHaveAttribute('href','/dashboard/settings?section=appearance&panel=export#export-settings');
    });
    it('allows only the existing callbacks when authorized by the page',()=>{
        const cb=setup({exportDisabled:true,periodDisabled:false,selectedDeleteDisabled:false});
        const dlg=screen.getByRole('dialog',{name:'Дії архіву'});
        expect(within(dlg).getByRole('button',{name:'Експорт в Excel'})).toBeDisabled();
        fireEvent.click(within(dlg).getByRole('button',{name:'Видалити за період'}));expect(cb.onPeriodDelete).toHaveBeenCalledOnce();expect(cb.onClose).toHaveBeenCalledOnce();
        fireEvent.click(within(dlg).getByRole('button',{name:'Видалити вибрані (2)'}));expect(cb.onSelectedDelete).toHaveBeenCalledOnce();
    });
});
