import {act,render,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {ActiveMailActivity} from '../active-mail-activity';
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-27T11:51:00Z'));vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');vi.spyOn(navigator,'onLine','get').mockReturnValue(true);});
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
describe('no idle wake requests',()=>{
    it('visible mount starts one request, then an idle visible tab makes no more requests',async()=>{
        const fetch=vi.fn().mockResolvedValue(new Response(null,{status:204}));vi.stubGlobal('fetch',fetch);
        render(<ActiveMailActivity/>);await act(async()=>{});
        expect(fetch).toHaveBeenCalledTimes(1);expect(fetch.mock.calls[0][0]).toBe('/api/mail-activity');
        await act(async()=>{await vi.advanceTimersByTimeAsync(60*60_000);});
        expect(fetch).toHaveBeenCalledTimes(1);
    });
    it('no request for hidden or offline mount',()=>{
        const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
        vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
        const r=render(<ActiveMailActivity/>);expect(fetch).not.toHaveBeenCalled();r.unmount();
        vi.spyOn(document,'visibilityState','get').mockReturnValue('visible');
        vi.spyOn(navigator,'onLine','get').mockReturnValue(false);
        render(<ActiveMailActivity/>);expect(fetch).not.toHaveBeenCalled();
    });
});
