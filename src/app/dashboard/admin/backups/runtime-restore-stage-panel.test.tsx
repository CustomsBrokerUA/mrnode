import {afterEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,cleanup} from '@testing-library/react';
import {RuntimeRestoreStagePanel} from './runtime-restore-stage-panel';

const receiptId='1ff4eff6-e926-46c8-a967-5f6901de50b9',ticket='a'.repeat(64);
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('reauthenticates separately, streams the encrypted file, and clearly says no restore was started',async()=>{
    const fetcher=vi.fn(async(url:RequestInfo|URL,_init?:RequestInit)=>String(url).endsWith('/authorize')?
        Response.json({receiptId,ticket,expiresAt:'2026-12-22T16:00:00Z'}):Response.json({receiptId,status:'verified'}));
    vi.stubGlobal('fetch',fetcher);
    render(<RuntimeRestoreStagePanel catalogRevision={7}/>);
    const file=new File([new Uint8Array(120)],'fake.mrnode',{type:'application/octet-stream'});
    fireEvent.change(screen.getByLabelText('Файл зашифрованої копії'),{target:{files:[file]}});
    fireEvent.change(screen.getByLabelText('Пароль MRNode'),{target:{value:'fixture-only'}});
    fireEvent.submit(screen.getByRole('button',{name:'Перевірити файл копії'}).closest('form')!);
    await screen.findByText('Зашифрований файл і підпис перевірено. Робочу базу не змінено; відновлення не запускали.');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[0][1]!.body as string)).toEqual({catalogRevision:7,password:'fixture-only'});
    expect(fetcher.mock.calls[1][1]?.body).toBe(file);
    expect(fetcher.mock.calls[1][1]?.headers).toEqual({Authorization:'Bearer '+ticket,'Content-Type':'application/octet-stream'});
    expect(screen.getByLabelText('Пароль MRNode')).toHaveValue('');
});
it('does not upload encrypted file if password authorization fails',async()=>{
    const fetcher=vi.fn(async()=>new Response(null,{status:403}));vi.stubGlobal('fetch',fetcher);
    render(<RuntimeRestoreStagePanel catalogRevision={7}/>);
    fireEvent.change(screen.getByLabelText('Файл зашифрованої копії'),{target:{files:[new File([new Uint8Array(120)],'fake.mrnode')]}});
    fireEvent.change(screen.getByLabelText('Пароль MRNode'),{target:{value:'wrong'}});
    fireEvent.submit(screen.getByRole('button',{name:'Перевірити файл копії'}).closest('form')!);
    await screen.findByRole('alert');expect(fetcher).toHaveBeenCalledOnce();
});

it('requires an additional owner action before saving an exact plan, never sends a private key',async()=>{
    const fetcher=vi.fn(async(url:RequestInfo|URL,_init?:RequestInit)=>String(url).endsWith('/authorize')?
        Response.json({receiptId,ticket,expiresAt:'2026-12-22T16:00:00Z'}):String(url).endsWith('/prepare')?
        new Response('{"fixture":"short-lived-plan"}',{headers:{'Content-Disposition':'attachment; filename="mrnode-restore-plan.json"'}}):
        Response.json({receiptId,status:'verified'}));
    vi.stubGlobal('fetch',fetcher);
    const create=vi.fn(()=> 'blob:synthetic'),revoke=vi.fn();
    const RealURL=URL;
    class FixtureURL extends RealURL {static createObjectURL=create;static revokeObjectURL=revoke;}
    vi.stubGlobal('URL',FixtureURL);
    const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>{});
    render(<RuntimeRestoreStagePanel catalogRevision={7} prepareEnabled/>);
    expect(screen.queryByRole('button',{name:'Підготувати план відновлення'})).toBeNull();
    fireEvent.change(screen.getByLabelText('Файл зашифрованої копії'),{target:{files:[new File([new Uint8Array(120)],'fake.mrnode')]}});
    fireEvent.change(screen.getByLabelText('Пароль MRNode'),{target:{value:'fixture-only'}});
    fireEvent.submit(screen.getByRole('button',{name:'Перевірити файл копії'}).closest('form')!);
    const button=await screen.findByRole('button',{name:'Підготувати план відновлення'});
    expect(fetcher).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText('Підтверди пароль MRNode'),{target:{value:'fixture-only'}});
    fireEvent.submit(button.closest('form')!);
    await screen.findByText(/Тимчасовий план передано браузеру/);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetcher.mock.calls[2][1]!.body as string)).toEqual({receiptId,catalogRevision:7,password:'fixture-only'});
    expect(click).toHaveBeenCalledOnce();expect(create).toHaveBeenCalledOnce();
});
