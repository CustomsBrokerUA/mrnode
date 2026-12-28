// @vitest-environment node
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {activeObserverConfig,activeObserverReady,pullActiveMailObservation} from '../active-mail-observer-pull';
const now=new Date('2026-12-27T11:51:00Z');
const probe={subject:'[MRNode automatic delivery check] 2026-12-27T10Z',probeStartedAt:new Date('2026-12-27T11:30:00Z'),
    probeAcceptedAt:new Date('2026-12-27T11:30:02Z'),observedAt:new Date('2026-12-27T11:30:02Z'),status:'waiting'};
const url='https://script.google.com/macros/s/test-only/exec',key='a'.repeat(64);
const response=(mailbox:string, receivedAt?:string,slot='2026-12-27T10Z')=>Response.json({marker:'mrnode-mail-pull-v1',slot,mailbox,receivedAt});
beforeEach(()=>{vi.stubEnv('MRNODE_MAIL_OBSERVER_PULL_URL',url);vi.stubEnv('MRNODE_MAIL_OBSERVER_KEY',key);});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe('request-driven read-only Gmail observer',()=>{
    it('rejects unsafe config before transport',async()=>{
        expect(activeObserverConfig('https://evil.invalid/foo',key)).toBeNull();
        vi.stubEnv('MRNODE_MAIL_OBSERVER_PULL_URL','https://evil.invalid/foo');
        const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
        expect(await pullActiveMailObservation(probe,now)).toEqual({mailbox:'unavailable'});
        expect(fetch).not.toHaveBeenCalled();
    });
    it('requires the exact authenticated readiness marker; never forwards key to Google content GET',async()=>{
        const fetch=vi.fn().mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com/macros/echo?x=synthetic'}}))
            .mockResolvedValueOnce(Response.json({marker:'mrnode-mail-ready-v1',ready:true}));
        vi.stubGlobal('fetch',fetch);
        expect(await activeObserverReady()).toBe(true);
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({key,request:'ready'});
        expect(fetch.mock.calls[1][1]).toMatchObject({method:'GET',redirect:'error'});
        expect(fetch.mock.calls[1][1].body).toBeUndefined();expect(fetch.mock.calls[1][1].headers).toBeUndefined();
    });
    it('fails closed on unavailable, wrong or surplus readiness markers and unsafe redirects',async()=>{
        const fetch=vi.fn().mockRejectedValueOnce(new Error('synthetic'))
            .mockResolvedValueOnce(Response.json({marker:'mrnode-mail-ready-v1',ready:false}))
            .mockResolvedValueOnce(Response.json({marker:'mrnode-mail-ready-v1',ready:true,extra:'not admitted'}))
            .mockResolvedValueOnce(new Response(null,{status:307,headers:{location:'https://script.googleusercontent.com/macros/echo'}}))
            .mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com/other'}}))
            .mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com.evil.invalid/macros/echo'}}));
        vi.stubGlobal('fetch',fetch);
        for(let i=0;i<6;i++)expect(await activeObserverReady()).toBe(false);
        expect(fetch).toHaveBeenCalledTimes(6);
        const abort=new AbortController();abort.abort();
        expect(await activeObserverReady(abort.signal)).toBe(false);expect(fetch).toHaveBeenCalledTimes(6);
    });
    it('does not query when submission was not actually accepted',async()=>{
        const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
        expect(await pullActiveMailObservation({...probe,probeAcceptedAt:null},now)).toEqual({mailbox:'unavailable'});
        expect(fetch).not.toHaveBeenCalled();
    });
    it('follows only the Google content redirect without forwarding the secret',async()=>{
        const fetch=vi.fn().mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com/macros/echo?x=synthetic'}}))
            .mockResolvedValueOnce(response('inbox','2026-12-27T11:30:03Z'));
        vi.stubGlobal('fetch',fetch);
        expect(await pullActiveMailObservation(probe,now)).toMatchObject({mailbox:'inbox',receivedAt:new Date('2026-12-27T11:30:03Z')});
        expect(fetch.mock.calls[0][0]).toBe(url);
        expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({key,slot:'2026-12-27T10Z',startedAt:probe.probeStartedAt.toISOString(),acceptedAt:probe.probeAcceptedAt.toISOString()});
        expect(fetch.mock.calls[1][1]).toMatchObject({method:'GET',redirect:'error'});
        expect(fetch.mock.calls[1][1].body).toBeUndefined();
        expect(fetch.mock.calls[1][1].headers).toBeUndefined();
    });
    it('does not follow a redirect outside exact Google origin',async()=>{
        const fetch=vi.fn().mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://script.googleusercontent.com.evil.invalid/'}}));
        vi.stubGlobal('fetch',fetch);
        expect(await pullActiveMailObservation(probe,now)).toEqual({mailbox:'unavailable'});
        expect(fetch).toHaveBeenCalledTimes(1);
    });
    it('never accepts an unbound slot, an old receipt or unbounded result',async()=>{
        const fetch=vi.fn().mockResolvedValueOnce(response('inbox','2026-12-27T10:00:00Z'))
            .mockResolvedValueOnce(response('missing',undefined,'2026-12-27T08Z'))
            .mockResolvedValueOnce(new Response('x'.repeat(513),{headers:{'content-type':'application/json'}}))
            .mockResolvedValueOnce(response('missing'));
        vi.stubGlobal('fetch',fetch);
        for(let i=0;i<3;i++)expect(await pullActiveMailObservation(probe,now)).toEqual({mailbox:'unavailable'});
        expect(await pullActiveMailObservation(probe,now)).toEqual({mailbox:'missing'});
    });
});
