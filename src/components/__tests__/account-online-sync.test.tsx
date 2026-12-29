import {act,cleanup,render} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import AccountOnlineSync from '../account-online-sync';

const base = new Date('2026-12-29T14:26:57Z').getTime();
let visibility: DocumentVisibilityState, online:boolean;
let fetchMock: ReturnType<typeof vi.fn>;
const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const advance=async(ms:number)=>{await act(async()=>{await vi.advanceTimersByTimeAsync(ms)});};
function posts(){return fetchMock.mock.calls.filter(([,i])=>i?.method==='POST').map(([url])=>new URL(String(url),'https://mrnode.brokerua.com').searchParams.get('companyId'));}
function id(url:unknown){return new URL(String(url),'https://mrnode.brokerua.com').searchParams.get('companyId')!;}
function wake(v:DocumentVisibilityState){visibility=v;document.dispatchEvent(new Event('visibilitychange'));}
describe('AccountOnlineSync, visible account-wide sequential queue',()=>{
 beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(base);visibility='visible';online=true;vi.spyOn(document,'visibilityState','get').mockImplementation(()=>visibility);vi.spyOn(navigator,'onLine','get').mockImplementation(()=>online);fetchMock=vi.fn();vi.stubGlobal('fetch',fetchMock);});
 afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();vi.restoreAllMocks();});
 it('drains nine ready details and rotates through all eligible companies, honoring the global request gate',async()=>{
  const remaining:Record<string,number>={a:9,b:2,c:0};let busy=0,maxBusy=0,completed=0;const actualProviderTimes:number[]=[];
  fetchMock.mockImplementation(async(url,init)=>{
    if(init?.method==='GET')return response({enabled:true,companyIds:['a','b','c']});
    const company=id(url);expect(Object.hasOwn(remaining,company)).toBe(true);
    busy++;maxBusy=Math.max(maxBusy,busy);await new Promise<void>(resolve=>setTimeout(resolve,750));busy--;
    let lastCompletedAt:string|undefined;
    if(remaining[company]>0){remaining[company]--;completed++;actualProviderTimes.push(Date.now());lastCompletedAt=new Date(Date.now()).toISOString();}
    return response({enabled:true,status:remaining[company]>0?'waiting':'up-to-date',pendingDetails:remaining[company],lastCompletedAt,globalNextRequestAt:new Date(Date.now()+1000).toISOString(),nextCheckNotBefore:remaining[company]>0?new Date(Date.now()+1000).toISOString():null});
  });
  const notify=vi.fn();render(<AccountOnlineSync onDataReady={notify}/>);
  await advance(35_000);
  expect(remaining).toEqual({a:0,b:0,c:0});
  expect(completed).toBe(11);
  expect(posts().slice(0,3)).toEqual(['a','b','c']);
  expect(maxBusy).toBe(1);
  expect(actualProviderTimes.every((t,i)=>!i||t-actualProviderTimes[i-1]>=1000)).toBe(true);
  expect(notify).toHaveBeenCalled();
 });
 it('does not call any endpoint hidden or offline; aborts a slow request and resumes when visible',async()=>{
  visibility='hidden';
  let slowResolve:(value:Response)=>void=()=>{};let signals:AbortSignal[]=[];
  fetchMock.mockImplementation((url,init)=>{
    if(init?.method==='GET')return Promise.resolve(response({enabled:true,companyIds:['a','b']}));
    signals.push(init.signal);
    if(signals.length===1)return new Promise<Response>(resolve=>{slowResolve=resolve;});
    return Promise.resolve(response({enabled:true,status:'up-to-date'}));
  });
  render(<AccountOnlineSync onDataReady={vi.fn()}/>);await advance(60_000);expect(fetchMock).not.toHaveBeenCalled();
  wake('visible');await advance(1000);expect(posts()).toEqual(['a']);
  wake('hidden');expect(signals[0].aborted).toBe(true);
  await advance(60_000);expect(posts()).toEqual(['a']);
  await act(async()=>slowResolve(response({enabled:true,status:'waiting',pendingDetails:9})));
  online=false;wake('visible');await advance(10_000);expect(posts()).toEqual(['a']);
  online=true;window.dispatchEvent(new Event('online'));await advance(3000);expect(posts().length).toBeGreaterThan(1);
 });
 it('does not stall another company when one is deferred; respects a future global gate',async()=>{
  fetchMock.mockImplementation(async(url,init)=>{
   if(init?.method==='GET')return response({enabled:true,companyIds:['a','b']});
   const company=id(url);
   if(company==='a')return response({enabled:true,status:'waiting',pendingDetails:9,nextCheckNotBefore:new Date(base+300_000).toISOString(),globalNextRequestAt:new Date(base+20_000).toISOString()});
   return response({enabled:true,status:'up-to-date'});
  });
  render(<AccountOnlineSync onDataReady={vi.fn()}/>);await advance(19_999);expect(posts()).toEqual(['a']);
  await advance(1001);expect(posts()).toEqual(['a','b']);
 });
 it('removes an inaccessible company and continues correctly; unauthorized session stops',async()=>{
  fetchMock.mockImplementation(async(url,init)=>{
   if(init?.method==='GET')return response({enabled:true,companyIds:['a','b','c']});
   if(id(url)==='a')return response({},403);
   if(id(url)==='b')return response({},401);
   return response({enabled:true,status:'up-to-date'});
  });
  render(<AccountOnlineSync onDataReady={vi.fn()}/>);await advance(10000);
  expect(posts()).toEqual(['a','b']);await advance(10*60_000);expect(posts()).toEqual(['a','b']);
 });
 it('when discovery says disabled, performs no Customs POST',async()=>{
  fetchMock.mockImplementation(async()=>response({enabled:false,companyIds:[]}));
  render(<AccountOnlineSync onDataReady={vi.fn()}/>);await advance(300000);expect(posts()).toEqual([]);
 });
 it('a UI refresh exception never leaves ready details stranded',async()=>{
  let left=3;
  fetchMock.mockImplementation(async(url,init)=>{
   if(init?.method==='GET')return response({enabled:true,companyIds:['a']});
   left--;return response({enabled:true,status:left>0?'waiting':'up-to-date',pendingDetails:left,lastCompletedAt:new Date(Date.now()).toISOString(),globalNextRequestAt:new Date(Date.now()+1000).toISOString()});
  });
  render(<AccountOnlineSync onDataReady={()=>{throw Error('synthetic refresh failure')}}/>);
  await advance(10_000);expect(left).toBe(0);
 });
});
