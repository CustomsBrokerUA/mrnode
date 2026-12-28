// @vitest-environment node
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {describe,it,expect,vi} from 'vitest';
const source=readFileSync('scripts/apps-script/mail-observer-bridge.js','utf8');
const key='a'.repeat(64);
function setup(active=true,found:any={mailbox:'inbox',receivedAt:'2026-12-27T11:31:00Z',id:'synthetic-id'}){
    const lookup=vi.fn(()=>found), verify=vi.fn(), outbound=vi.fn();
    class FixedDate extends Date {static now(){return Date.parse('2026-12-27T11:51:00Z');}}
    const context=vm.createContext({Date:FixedDate,PropertiesService:{getScriptProperties:()=>({getProperty:(k:string)=>k==='MRNODE_MAIL_ACTIVE_ONLY'?(active?'1':'0'):key})},
        ContentService:{MimeType:{JSON:'json'},createTextOutput:(content:string)=>({setMimeType:()=>JSON.parse(content)})},
        UrlFetchApp:{fetch:outbound},verifyMailboxConnection:verify});
    vm.runInContext(source,context);
    context.findAutomaticProbe_=lookup;
    const request=(body:Record<string,unknown>)=>context.doPost({postData:{contents:JSON.stringify(body)}});
    return {context,lookup,verify,outbound,request};
}
const payload={key,slot:'2026-12-27T10Z',startedAt:'2026-12-27T11:30:00.000Z',acceptedAt:'2026-12-27T11:30:02.000Z'};
describe('existing Gmail bridge in pull-only mode (synthetic VM)',()=>{
    it('existing scheduled trigger makes no calls',()=>{
        const x=setup();x.context.watchMail();expect(x.outbound).not.toHaveBeenCalled();expect(x.verify).not.toHaveBeenCalled();expect(x.lookup).not.toHaveBeenCalled();
    });
    it('readiness authenticates first and checks owner profile only, without message lookup',()=>{
        const x=setup();
        expect(x.request({key,request:'ready'})).toEqual({marker:'mrnode-mail-ready-v1',ready:true});
        expect(x.verify).toHaveBeenCalledTimes(1);expect(x.lookup).not.toHaveBeenCalled();expect(x.outbound).not.toHaveBeenCalled();
        expect(x.request({key:'b'.repeat(64),request:'ready'}).mailbox).toBe('unavailable');
        expect(x.request({key,request:'ready',slot:'2026-12-27T10Z'}).mailbox).toBe('unavailable');
        expect(x.verify).toHaveBeenCalledTimes(1);
        x.verify.mockImplementationOnce(()=>{throw Error('synthetic permissions');});
        expect(x.request({key,request:'ready'}).mailbox).toBe('unavailable');expect(x.lookup).not.toHaveBeenCalled();
        const off=setup(false);expect(off.request({key,request:'ready'}).mailbox).toBe('unavailable');expect(off.verify).not.toHaveBeenCalled();
    });
    it('verifies only the fixed subject and returns no message id',()=>{
        const x=setup();expect(x.request(payload)).toEqual({marker:'mrnode-mail-pull-v1',slot:payload.slot,mailbox:'inbox',receivedAt:'2026-12-27T11:31:00Z'});
        expect(x.lookup).toHaveBeenCalledWith(Date.parse('2026-12-27T10:00:00Z'),payload.slot);expect(x.outbound).not.toHaveBeenCalled();
    });
    it('fails closed before Gmail access if disabled, wrong key, too early or arbitrary fields',()=>{
        const x=setup();for(const value of [{...payload,key:'b'.repeat(64)},{...payload,acceptedAt:'2026-12-27T11:49:00Z'},{...payload,to:'other@example.invalid'},{...payload,slot:'2026-12-27T12Z'}]){
            expect(x.request(value).mailbox).toBe('unavailable');
        }
        expect(x.verify).not.toHaveBeenCalled();
        const off=setup(false);expect(off.request(payload).mailbox).toBe('unavailable');expect(off.lookup).not.toHaveBeenCalled();
    });
    it('rejects old receipts and does not infer delivery from absent mail',()=>{
        expect(setup(true,{mailbox:'inbox',receivedAt:'2026-12-27T11:29:00Z'}).request(payload).mailbox).toBe('unavailable');
        expect(setup(true,{mailbox:'missing'}).request(payload)).toEqual({marker:'mrnode-mail-pull-v1',slot:payload.slot,mailbox:'missing'});
    });
});
