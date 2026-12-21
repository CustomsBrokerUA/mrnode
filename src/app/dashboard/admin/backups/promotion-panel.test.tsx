import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { BackupActionPanel, type BackupPanelAdapter } from './action-panel';
import type { DatabaseCatalog } from '@/lib/admin-database-backup/catalog-policy';
const catalog:DatabaseCatalog={revision:9,activeDatabaseId:'new',entries:[
    {id:'new',label:'Відновлена',state:'active',managed:true,retentionHold:false,revision:9},
    {id:'old',label:'Попередня',state:'retired',managed:true,retentionHold:true,revision:9},
]};
const label='Зробити поточну базу основною замість Попередня';
const stage:BackupPanelAdapter['stage']=async()=>({status:'unavailable'});
it('does not expose an unconnected promotion action',()=>{
    render(<BackupActionPanel initialCatalog={catalog} adapter={{stage,submit:async()=>({status:'denied'})}}/>);
    expect(screen.queryByRole('button',{name:label})).toBeNull();
});
it('never deletes during promotion and only offers separate deletion after the server releases the hold',async()=>{
    const submit=vi.fn<BackupPanelAdapter['submit']>()
        .mockResolvedValueOnce({status:'needs-recovery-point'})
        .mockResolvedValueOnce({status:'accepted',catalog:{...catalog,revision:10,entries:catalog.entries.map(e=>e.id==='old'?{...e,retentionHold:false,revision:10}:e)}});
    render(<BackupActionPanel initialCatalog={catalog} adapter={{stage,submit,permanentPromotionEnabled:true}}/>);
    fireEvent.click(screen.getByRole('button',{name:label}));
    const form=screen.getByRole('form',{name:'Підтвердження дії з базою'});
    expect(within(form).getByText(/не буде видалено цією дією/)).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Код бази'),{target:{value:'old'}});
    fireEvent.change(within(form).getByLabelText('Пароль MRNode'),{target:{value:'synthetic-test'}});
    fireEvent.submit(form);
    await screen.findByText(/незалежної резервної копії/);
    expect(screen.queryByRole('button',{name:'Видалити Попередня'})).toBeNull();
    fireEvent.change(within(form).getByLabelText('Пароль MRNode'),{target:{value:'synthetic-test'}});
    fireEvent.submit(form);
    await screen.findByText(/Попередню не видалено/);
    expect(screen.getByRole('button',{name:'Видалити Попередня'})).toBeTruthy();
    expect(screen.queryByRole('button',{name:'Видалити Відновлена'})).toBeNull();
    expect(submit.mock.calls.map(([input])=>input.command.kind)).toEqual(['make-active-permanent','make-active-permanent']);
});

it('shows the follow-up action in the active database card only', () => {
    render(<BackupActionPanel initialCatalog={catalog} adapter={{stage, submit: async () => ({status:'denied'}), permanentPromotionEnabled:true, promotionCandidateId:'new'}}/>);
    const rows=screen.getAllByRole('listitem');
    const activeRow=rows.find(row=>within(row).queryByText('Відновлена',{exact:true}))!;
    const retiredRow=rows.find(row=>within(row).queryByText('Попередня',{exact:true}))!;
    expect(within(activeRow).getByRole('button',{name:label})).toBeTruthy();
    expect(within(retiredRow).queryByRole('button',{name:label})).toBeNull();
});
it('hides unavailable switch and promotion choices and explains throttling', async () => {
    const submit=vi.fn<BackupPanelAdapter['submit']>().mockResolvedValue({status:'throttled'});
    const spare={id:'spare',label:'Зайва копія',state:'restored' as const,managed:true,retentionHold:false,revision:1};
    render(<BackupActionPanel initialCatalog={{...catalog,entries:[...catalog.entries,spare]}}
        adapter={{stage,submit,permanentPromotionEnabled:true,promotionCandidateId:'other',switchableDatabaseIds:['new','old'],credentialLabel:'Код тестового стенду'}}/>);
    expect(screen.queryByRole('button',{name:label})).toBeNull();
    expect(screen.queryByRole('button',{name:'Перемкнутися на Зайва копія'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Перемкнутися на Попередня'}));
    const form=screen.getByRole('form',{name:'Підтвердження дії з базою'});
    expect(within(form).getByRole('heading',{name:'Перемкнути: «Відновлена» → «Попередня»'})).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('Код бази'),{target:{value:'old'}});
    fireEvent.change(within(form).getByLabelText('Код тестового стенду'),{target:{value:'synthetic-test'}});
    fireEvent.submit(form);
    expect((await screen.findByRole('alert')).textContent).toContain('Забагато підтверджень');
});
