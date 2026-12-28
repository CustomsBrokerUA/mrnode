// @vitest-environment node
import {describe,it,expect} from 'vitest';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';

const source=readFileSync('public/mrnode-wake-sw.js','utf8');
const origin='https://fixture.invalid';
type FakeRequest={method:string;mode:string;url:string};
function worker(network:(input:any,options:any)=>Promise<Response>){
    const handlers=new Map<string,(event:any)=>void>(),calls:Array<{input:any;options:any}>=[];
    const registration={unregistered:0,async unregister(){this.unregistered++;return true}};
    const self={location:{origin},registration,clients:{async claim(){}},addEventListener:(type:string,handler:(event:any)=>void)=>handlers.set(type,handler)};
    vm.runInContext(source,vm.createContext({self,URL,Response,AbortController,setTimeout,clearTimeout,crypto:webcrypto,
        fetch:async(input:any,options:any)=>{calls.push({input,options});return network(input,options);}}));
    function dispatch({method='GET',mode='navigate',path='/dashboard',host=origin}={}){
        const request:FakeRequest={method,mode,url:host+path};let result:Promise<Response>|undefined;
        handlers.get('fetch')!({request,respondWith(value:Promise<Response>){result=value;}});
        return {request,result};
    }
    return {dispatch,calls,registration};
}
async function waitingShell(){
    const x=worker(async()=>new Response('<html>cold</html>',{headers:{'Content-Type':'text/html'}}));
    const response=await x.dispatch().result!;
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html=await response.text();expect(html).not.toContain('fixture');
    return html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)![1];
}
async function shellHarness(script:string){
    let reloads=0,resolveFetch!:(r:Response)=>void;
    const requests:Array<{input:string;options:RequestInit}>=[];
    const elements=new Map<string,any>(),docHandlers=new Map<string,()=>void>(),winHandlers=new Map<string,()=>void>();
    for(const id of ['status','timer','retry','card'])elements.set(id,{textContent:'',hidden:true,classList:{add(){}},addEventListener(){}});
    const document={visibilityState:'visible',getElementById:(id:string)=>elements.get(id),addEventListener:(type:string,fn:()=>void)=>docHandlers.set(type,fn)};
    const window={addEventListener:(type:string,fn:()=>void)=>winHandlers.set(type,fn)};
    const fetch=(input:string,options:RequestInit)=>{requests.push({input,options});return new Promise<Response>(resolve=>{resolveFetch=resolve;});};
    vm.runInContext(script,vm.createContext({document,window,navigator:{onLine:true},location:{reload(){reloads++;}},Date,
        fetch,AbortController,setTimeout:()=>1,clearTimeout(){},setInterval:()=>2,clearInterval(){}}));
    return {document,docHandlers,winHandlers,requests,get reloads(){return reloads;},
        async resolveReady(){resolveFetch(Response.json({marker:'mrnode-ready-v1',enabled:true}));await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));}};
}
describe('wake service worker boundaries',()=>{
    it('bypasses native backup POST/API readiness and all non-dashboard navigation',()=>{
        const x=worker(async()=>{throw Error('network not expected');});
        for(const req of [{method:'POST',path:'/api/admin/backups/download'},{method:'GET',mode:'cors',path:'/api/admin/backups/readiness'},
            {path:'/api/admin/backups/download'},{method:'POST',path:'/dashboard'},{path:'/login'},
            {path:'/api/auth/callback/google'},{path:'/dashboard-extra'},{mode:'cors',path:'/dashboard/archive'},
            {host:'https://other.invalid',path:'/dashboard'}])expect(x.dispatch(req).result).toBeUndefined();
        expect(x.calls).toHaveLength(0);
    });
    it('omits credentials on readiness; preserves exact dashboard navigation request unchanged',async()=>{
        const x=worker(async(input)=>input==='/api/wake-ready'?Response.json({marker:'mrnode-ready-v1',enabled:true}):new Response('dashboard'));
        for(const path of ['/dashboard','/dashboard/archive?company=fixture#section']){
            const {request,result}=x.dispatch({path});expect(await (await result!).text()).toBe('dashboard');
            const calls=x.calls.slice(-2);
            expect(calls[0].input).toBe('/api/wake-ready');
            expect(calls[0].options).toMatchObject({credentials:'omit',cache:'no-store',redirect:'error'});
            expect(calls[1].input).toBe(request);
        }
        expect(x.registration.unregistered).toBe(0);
    });
    it('flag off unregisters only this worker and keeps navigation',async()=>{
        const x=worker(async(input)=>input==='/api/wake-ready'?Response.json({marker:'mrnode-ready-v1',enabled:false}):new Response('dashboard'));
        expect(await (await x.dispatch().result!).text()).toBe('dashboard');expect(x.registration.unregistered).toBe(1);
    });
    it('aborts a pending readiness on hide; late response cannot reload, visible return resumes',async()=>{
        const h=await shellHarness(await waitingShell());expect(h.requests).toHaveLength(1);
        h.document.visibilityState='hidden';h.docHandlers.get('visibilitychange')!();
        expect(h.requests[0].options.signal?.aborted).toBe(true);
        await h.resolveReady();expect(h.reloads).toBe(0);expect(h.requests).toHaveLength(1);
        h.document.visibilityState='visible';h.docHandlers.get('visibilitychange')!();
        expect(h.requests).toHaveLength(2);await h.resolveReady();expect(h.reloads).toBe(1);
    });
    it('aborts on pagehide; a late success never starts another navigation',async()=>{
        const h=await shellHarness(await waitingShell());h.winHandlers.get('pagehide')!();
        expect(h.requests[0].options.signal?.aborted).toBe(true);
        await h.resolveReady();expect(h.reloads).toBe(0);expect(h.requests).toHaveLength(1);
    });
});
