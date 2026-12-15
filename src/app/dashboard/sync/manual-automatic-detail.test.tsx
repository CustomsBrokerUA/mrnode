import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ManualAutomaticDetail } from './manual-automatic-detail';

const mocks = vi.hoisted(()=>({list:vi.fn(),queue:vi.fn()}));
vi.mock('@/actions/manual-background-detail',()=>({listMissingAutomaticDetails:mocks.list,queueSingleAutomaticDetail:mocks.queue}));
beforeEach(() => vi.clearAllMocks());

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

it('uses only the selected company and resets a late request when the selection changes', async () => {
    let finishOld: (result: unknown) => void = () => {};
    mocks.list.mockImplementation((_needle: string, companyId?: string) => companyId === 'old-company'
        ? new Promise(resolve => { finishOld = resolve; })
        : Promise.resolve({ needsToken: false, companyId: 'new-company', companyName: 'Тестова компанія Б',
            items: [{ id: 'new-md', mrn: 'NEW-MD' }] }));
    mocks.queue.mockResolvedValue({ ok: true, status: 'queued' });
    const { rerender } = render(<ManualAutomaticDetail selectedCompanyId="old-company" />);
    expect(mocks.list).toHaveBeenCalledWith('', 'old-company');
    rerender(<ManualAutomaticDetail selectedCompanyId="new-company" />);
    const select = await screen.findByRole('combobox', { name: 'Митна декларація' });
    expect(screen.getByText(/Тестова компанія Б/)).toBeVisible();
    await act(async () => finishOld({ companyId: 'old-company', companyName: 'Тестова компанія А', items: [{ id: 'old-md', mrn: 'OLD-MD' }] }));
    fireEvent.change(select, { target: { value: 'new-md' } });
    fireEvent.click(screen.getByRole('button', { name: 'Додати одну МД до черги' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Дані ще не отримано');
    expect(mocks.queue).toHaveBeenCalledExactlyOnceWith('new-company', 'new-md', 'selected');
    expect(screen.queryByText(/Тестова компанія А|OLD-MD/)).not.toBeInTheDocument();
});
