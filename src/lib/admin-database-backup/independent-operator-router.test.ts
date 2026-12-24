// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {createIndependentOperatorRouter} from './independent-operator-router';
it('accepts only the exact HTTPS origin and explicit enabled routes',async()=>{
    const origin='https://operator.fixture.invalid',proof=vi.fn(async()=>Response.json({status:'fixture'}));
    const handle=createIndependentOperatorRouter({origin,proof});
    const req=(url:string,method='POST',headers?:HeadersInit)=>new Request(url,{method,headers});
    expect((await handle(req(origin+'/internal/mrnode/backup-proof'))).status).toBe(200);
    for(const invalid of [
        req('http://operator.fixture.invalid/internal/mrnode/backup-proof'),
        req('https://other.fixture.invalid/internal/mrnode/backup-proof'),
        req(origin+'/internal/mrnode/backup-proof?other=true'),
        req(origin+'/internal/mrnode/backup-proof','GET'),
        req(origin+'/internal/mrnode/backup-proof','POST',{Host:'other.fixture.invalid'}),
        req(origin+'/internal/mrnode/restore-plan'),
        req(origin+'/dashboard'),
    ])expect((await handle(invalid)).status).toBe(404);
    expect(proof).toHaveBeenCalledOnce();
});
