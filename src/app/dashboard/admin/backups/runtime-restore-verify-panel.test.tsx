import {afterEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,cleanup} from '@testing-library/react';
import {RuntimeRestoreVerifyPanel} from './runtime-restore-verify-panel';
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('requires password and explicit owner action with no target or key supplied',async()=>{
    const fetcher=vi.fn(async()=>Response.json({status:'registered'}));vi.stubGlobal('fetch',fetcher);
    render(<RuntimeRestoreVerifyPanel catalogRevision={2}/>);
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Підтверди пароль MRNode'),{target:{value:'fixture'}});
    fireEvent.submit(screen.getByRole('button',{name:'Перевірити та додати окрему базу'}).closest('form')!);
    await screen.findByText(/Окрему відновлену базу підтверджено/);
    expect(fetcher).toHaveBeenCalledWith('/api/admin/backups/restore/verify',expect.objectContaining({body:JSON.stringify({catalogRevision:2,password:'fixture'})}));
    expect(screen.queryByRole('button')).toBeNull();
});
