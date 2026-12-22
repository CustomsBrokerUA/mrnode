import {afterEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,cleanup} from '@testing-library/react';
import {RuntimeManagementPanel} from './runtime-management-panel';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const catalog={revision:2,activeDatabaseId:'active',entries:[
    {id:'active',label:'Робоча',state:'active' as const,revision:2,managed:true,retentionHold:false},
    {id:'old',label:'Попередня',state:'retired' as const,revision:1,managed:true,retentionHold:true},
    {id:'unused',label:'Зайва',state:'restored' as const,revision:2,managed:true,retentionHold:false},
]};
it('never offers active or retained deletion; explicit confirmation only for unused target',async()=>{
    const fetcher=vi.fn(async()=>Response.json({status:'deletion-started'},{status:202}));vi.stubGlobal('fetch',fetcher);
    render(<RuntimeManagementPanel catalog={catalog}/>);
    expect(screen.queryByRole('button',{name:'Видалити Робоча'})).toBeNull();
    expect(screen.queryByRole('button',{name:'Видалити Попередня'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Видалити Зайва'}));
    fireEvent.change(screen.getByLabelText('Підтверди пароль MRNode'),{target:{value:'fixture'}});
    const form=screen.getByRole('button',{name:'Підтвердити видалення'}).closest('form')!;
    fireEvent.submit(form);expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));fireEvent.submit(form);
    await screen.findByText(/Видалення окремої бази розпочато/);
    expect(fetcher).toHaveBeenCalledWith('/api/admin/backups/manage',expect.objectContaining({body:JSON.stringify({command:{kind:'delete',databaseId:'unused',databaseRevision:2,catalogRevision:2,confirmation:'unused'},password:'fixture'})}));
});
it('promotion says old database remains, not deleted',async()=>{
    const fetcher=vi.fn(async()=>Response.json({status:'promoted'}));vi.stubGlobal('fetch',fetcher);
    render(<RuntimeManagementPanel catalog={catalog}/>);
    fireEvent.click(screen.getByRole('button',{name:/Зробити Робоча основною/}));
    fireEvent.change(screen.getByLabelText('Підтверди пароль MRNode'),{target:{value:'fixture'}});
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.submit(screen.getByRole('button',{name:'Закріпити як основну'}).closest('form')!);
    await screen.findByText(/Попередню не видалено/);
});
