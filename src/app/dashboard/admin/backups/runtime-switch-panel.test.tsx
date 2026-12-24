import {afterEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,cleanup} from '@testing-library/react';
import {RuntimeSwitchPanel} from './runtime-switch-panel';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
const catalog={revision:2,activeDatabaseId:'old',entries:[
    {id:'old',label:'Основна',state:'active' as const,revision:1,managed:true,retentionHold:false},
    {id:'target',label:'Відновлена',state:'restored' as const,revision:2,managed:true,retentionHold:false},
]};
it('shows exact from/to, confirmation and password; does not claim switch has finished',async()=>{
    const fetcher=vi.fn(async()=>Response.json({status:'accepted'},{status:202}));vi.stubGlobal('fetch',fetcher);
    render(<RuntimeSwitchPanel catalog={catalog}/>);
    fireEvent.click(screen.getByRole('button',{name:'Перемкнутися на Відновлена'}));
    expect(screen.getByText('Основна → Відновлена')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Підтверди пароль MRNode'),{target:{value:'fixture'}});
    const form=screen.getByRole('button',{name:'Підтвердити перемикання'}).closest('form')!;
    fireEvent.submit(form);expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.submit(form);
    await screen.findByText(/Перемикання розпочато/);
    expect(fetcher).toHaveBeenCalledWith('/api/admin/backups/switch',expect.objectContaining({body:JSON.stringify({password:'fixture',intent:{fromId:'old',toId:'target',toRevision:2,catalogRevision:2,confirmation:'target'}})}));
    expect(screen.queryByRole('button',{name:'Підтвердити перемикання'})).toBeNull();
});
