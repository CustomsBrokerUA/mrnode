import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render,screen,fireEvent,waitFor,cleanup } from '@testing-library/react';
import { DownloadPanel } from './download-panel';
describe('backup download panel',()=>{
    beforeEach(()=>{vi.stubGlobal('fetch',vi.fn());});
    afterEach(()=>{cleanup();vi.unstubAllGlobals();});
    it('shows progress, clears password and gives non-silent server refusal',async()=>{
        const fetchMock=vi.mocked(fetch);
        let finish!:(r: Response)=>void;
        fetchMock.mockImplementation(()=>new Promise(resolve=>finish=resolve));
        render(<DownloadPanel/>);
        const password=screen.getByLabelText('Пароль MRNode') as HTMLInputElement;
        fireEvent.change(password,{target:{value:'fake-password'}});
        fireEvent.click(screen.getByRole('button',{name:'Зберегти зашифровану копію'}));
        expect(password.value).toBe('');
        expect(screen.getByRole('status').textContent).toContain('Готуємо');
        expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toEqual({password:'fake-password'});
        finish(new Response(null,{status:403}));
        await waitFor(()=>expect(screen.getByRole('alert').textContent).toContain('Не вдалося підтвердити'));
        expect((screen.getByRole('button',{name:'Зберегти зашифровану копію'}) as HTMLButtonElement).disabled).toBe(false);
    });
});
