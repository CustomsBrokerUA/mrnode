import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { DownloadPanel } from './download-panel';

describe('backup download panel readiness',()=>{
    it('keeps the modern owner download native form protected and idle until an explicit submission',()=>{
        render(<DownloadPanel modern />);
        const region=screen.getByRole('region',{name:'Зберегти зашифровану копію'});
        expect(region).toHaveAttribute('data-register','true');
        const password=screen.getByLabelText('Пароль MRNode') as HTMLInputElement;
        const button=screen.getByRole('button',{name:'Зберегти зашифровану копію'}) as HTMLButtonElement;
        expect(password.type).toBe('password');
        expect(password.value).toBe('');
        expect(button.form?.method).toBe('post');
        expect(button.form?.getAttribute('action')).toBe('/api/admin/backups/download');
        expect(button.form?.enctype).toBe('application/x-www-form-urlencoded');
        expect(fetch).not.toHaveBeenCalled();
    });

    beforeEach(()=>{vi.stubGlobal('fetch',vi.fn());});
    afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
    const ready=()=>Response.json({ready:true});
    function setup(){
        let serialized:FormData|undefined;
        const native=vi.spyOn(HTMLFormElement.prototype,'requestSubmit').mockImplementation(function(this: HTMLFormElement){
            expect(fireEvent.submit(this)).toBe(true);
            serialized=new FormData(this);
            fireEvent(this,new Event('formdata'));
        });
        render(<DownloadPanel/>);
        const password=screen.getByLabelText('Пароль MRNode') as HTMLInputElement;
        const button=screen.getByRole('button',{name:'Зберегти зашифровану копію'}) as HTMLButtonElement;
        const form=button.form!;
        fireEvent.change(password,{target:{value:'fake + & = % пароль'}});
        return {form,password,button,native,serialized:()=>serialized};
    }
    function expectNoSecretReadiness(){
        for(const [url,options] of vi.mocked(fetch).mock.calls){
            expect(url).toBe('/api/admin/backups/readiness');
            expect(options).toMatchObject({method:'GET',cache:'no-store',credentials:'same-origin',redirect:'error'});
            expect(options?.body).toBeUndefined();
        }
    }
    it('warms with no password; one native POST after exact readiness; clears after serialization',async()=>{
        let release!:(response:Response)=>void;
        vi.mocked(fetch).mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
        const x=setup();
        expect(x.form.method).toBe('post');expect(x.form.getAttribute('action')).toBe('/api/admin/backups/download');
        expect(x.form.enctype).toBe('application/x-www-form-urlencoded');
        expect(x.password.type).toBe('password');expect(x.password.required).toBe(true);
        expect(fireEvent.submit(x.form)).toBe(false);
        expect(fireEvent.submit(x.form)).toBe(false);
        expect(x.native).not.toHaveBeenCalled();expect(fetch).toHaveBeenCalledTimes(1);
        expect(x.password.value).toBe('fake + & = % пароль');expectNoSecretReadiness();
        release(ready());
        await waitFor(()=>expect(x.native).toHaveBeenCalledTimes(1));
        expect(x.serialized()?.get('password')).toBe('fake + & = % пароль');
        expect(x.password.value).toBe('');
        expect(screen.getByRole('status').textContent).toBe('Запит надіслано. Перевір стан у завантаженнях браузера.');
        expect(screen.getByRole('status').textContent).not.toContain('збережено');
    });
    it('does not dispatch on a denied owner check',async()=>{
        vi.mocked(fetch).mockResolvedValue(new Response(null,{status:403}));
        const x=setup();fireEvent.submit(x.form);
        await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Доступ'));
        expect(x.native).not.toHaveBeenCalled();expect(fetch).toHaveBeenCalledTimes(1);expectNoSecretReadiness();
    });
    it('ignores cold HTML and JSON without the exact marker, then dispatches once after readiness',async()=>{
        vi.useFakeTimers();
        vi.mocked(fetch).mockResolvedValueOnce(new Response('<html>Starting</html>',{headers:{'Content-Type':'text/html'}}))
            .mockResolvedValueOnce(Response.json({ready:false})).mockResolvedValueOnce(ready());
        const x=setup();fireEvent.submit(x.form);
        await act(async()=>{await vi.advanceTimersByTimeAsync(1000);});
        expect(x.native).not.toHaveBeenCalled();
        await act(async()=>{await vi.advanceTimersByTimeAsync(5000);});
        expect(fetch).toHaveBeenCalledTimes(3);expect(x.native).toHaveBeenCalledTimes(1);expectNoSecretReadiness();
    });
    it('stops bounded readiness polling on permanent interstitial without any native POST',async()=>{
        vi.useFakeTimers();
        vi.mocked(fetch).mockImplementation(async()=>new Response('<html>Starting</html>',{headers:{'Content-Type':'text/html'}}));
        const x=setup();fireEvent.submit(x.form);
        await act(async()=>{await vi.advanceTimersByTimeAsync(91_000);});
        expect(screen.getByRole('alert').textContent).toContain('не підтвердив готовність');
        expect(x.native).not.toHaveBeenCalled();expectNoSecretReadiness();
        const count=vi.mocked(fetch).mock.calls.length;
        expect(count).toBeGreaterThan(1);expect(count).toBeLessThan(20);
        await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);});
        expect(fetch).toHaveBeenCalledTimes(count);expect(x.native).not.toHaveBeenCalled();
    });
});
