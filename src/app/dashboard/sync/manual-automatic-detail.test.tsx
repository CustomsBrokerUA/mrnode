import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ManualAutomaticDetail } from './manual-automatic-detail';

const mocks = vi.hoisted(()=>({list:vi.fn(),queue:vi.fn()}));
vi.mock('@/actions/manual-background-detail',()=>({listMissingAutomaticDetails:mocks.list,queueSingleAutomaticDetail:mocks.queue}));

it('lets an eligible member choose exactly one declaration and reports queued, not downloaded',async()=>{
    mocks.list.mockResolvedValue({needsToken:false,companyId:'fixture-company',items:[{id:'one',mrn:'TEST-ONE'},{id:'two',mrn:'TEST-TWO'}]});
    mocks.queue.mockResolvedValue({ok:true,status:'queued'});
    render(<ManualAutomaticDetail />);
    const select=await screen.findByRole('combobox',{name:'Митна декларація'});
    expect(screen.getByRole('button',{name:'Додати одну МД до черги'})).toBeDisabled();
    fireEvent.change(select,{target:{value:'two'}});
    fireEvent.click(screen.getByRole('button',{name:'Додати одну МД до черги'}));
    expect(await screen.findByRole('status')).toHaveTextContent('Дані ще не отримано');
    expect(mocks.queue).toHaveBeenCalledExactlyOnceWith('fixture-company','two');
});

it('reports blocked credential without allowing queueing',async()=>{
    mocks.list.mockResolvedValue({needsToken:true,companyId:'fixture-company',items:[]});
    render(<ManualAutomaticDetail />);
    expect(await screen.findByText(/перевірте доступ компанії/)).toBeVisible();
    expect(screen.queryByRole('button',{name:'Додати одну МД до черги'})).not.toBeInTheDocument();
});
