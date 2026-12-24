import {afterEach,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,waitFor,cleanup} from '@testing-library/react';
import {RuntimeDownloadPanel} from './runtime-download-panel';

const intent={kind:'download' as const,activeDatabaseId:'source',catalogRevision:7};
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks();});
function enter(){
    render(<RuntimeDownloadPanel intent={intent}/>);
    fireEvent.change(screen.getByLabelText('Пароль MRNode'),{target:{value:'fictional-only'}});
    fireEvent.click(screen.getByRole('button',{name:'Зберегти зашифровану копію'}));
}
it('clears the password, uses the exact owner download route, and never saves a denied response',async()=>{
    const fetcher=vi.fn(async(_url:RequestInfo|URL,_init?:RequestInit)=>new Response(null,{status:403}));vi.stubGlobal('fetch',fetcher);
    enter();
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Пароль MRNode')).toHaveValue('');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/admin/backups/download');
    expect(JSON.parse((fetcher.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({command:intent,password:'fictional-only'});
});
it('streams a complete response to the selected local file and then confirms save',async()=>{
    let count=0,closed=false;
    const writer=new WritableStream<Uint8Array>({write(chunk){count+=chunk.length;},close(){closed=true;}});
    const picker=vi.fn(async()=>({createWritable:async()=>writer}));vi.stubGlobal('showSaveFilePicker',picker);
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(Uint8Array.from({length:80},()=>7),{status:200,headers:{
        'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="mrnode-backup.mrnode"','Content-Length':'80',
    }})));
    enter();
    await screen.findByText('Зашифровану копію збережено.');
    expect(count).toBe(80);expect(closed).toBe(true);
    await waitFor(()=>expect(screen.getByRole('button',{name:'Зберегти зашифровану копію'})).not.toBeDisabled());
});

it('does not commit a truncated streamed file',async()=>{
    let closed=false,aborted=false;
    const writer=new WritableStream<Uint8Array>({close(){closed=true;},abort(){aborted=true;}});
    vi.stubGlobal('showSaveFilePicker',vi.fn(async()=>({createWritable:async()=>writer})));
    vi.stubGlobal('fetch',vi.fn(async()=>new Response(Uint8Array.from({length:75},()=>7),{status:200,headers:{
        'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="mrnode-backup.mrnode"','Content-Length':'80',
    }})));
    enter();
    await screen.findByRole('alert');
    expect(closed).toBe(false);expect(aborted).toBe(true);
});
