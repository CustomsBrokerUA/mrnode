import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { DownloadPanel } from './download-panel';

describe('backup download panel',()=>{
    beforeEach(()=>{vi.stubGlobal('fetch',vi.fn());});
    afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});

    it('submits a native form, clears the serialized password and reports only dispatch',()=>{
        render(<DownloadPanel/>);
        const password=screen.getByLabelText('Пароль MRNode') as HTMLInputElement;
        const button=screen.getByRole('button',{name:'Зберегти зашифровану копію'}) as HTMLButtonElement;
        const form=button.form!;
        expect(form).not.toBeNull();
        expect(form.method).toBe('post');
        expect(form.getAttribute('action')).toBe('/api/admin/backups/download');
        expect(form.enctype).toBe('application/x-www-form-urlencoded');
        expect(password.form).toBe(form);
        expect(password.type).toBe('password');
        expect(password.required).toBe(true);

        const value='fake + & = % пароль';
        fireEvent.change(password,{target:{value}});
        expect(fireEvent.submit(form)).toBe(true); // Native submission is not cancelled.
        expect(password.value).toBe(value); // The browser still needs to serialize it.
        const serialized=new FormData(form);
        expect([...serialized.entries()]).toEqual([['password',value]]);

        // jsdom does not perform native form navigation, so simulate the browser's
        // formdata event after its serialized entry list already exists.
        fireEvent(form,new Event('formdata'));
        expect(password.value).toBe('');
        expect(serialized.get('password')).toBe(value);
        expect(fetch).not.toHaveBeenCalled();
        const status=screen.getByRole('status').textContent;
        expect(status).toBe('Запит надіслано. Перевір стан у завантаженнях браузера.');
        expect(status).not.toContain('збережено');
        expect(button.disabled).toBe(false);
    });

    it('prevents an immediate duplicate submit without cancelling a later retry',()=>{
        const now=vi.spyOn(Date,'now').mockReturnValue(10_000);
        render(<DownloadPanel/>);
        const password=screen.getByLabelText('Пароль MRNode') as HTMLInputElement;
        const form=password.form!;
        fireEvent.change(password,{target:{value:'fake-password'}});
        expect(fireEvent.submit(form)).toBe(true);
        expect(fireEvent.submit(form)).toBe(false);
        now.mockReturnValue(11_001);
        expect(fireEvent.submit(form)).toBe(true);
        expect(fetch).not.toHaveBeenCalled();
    });
});
