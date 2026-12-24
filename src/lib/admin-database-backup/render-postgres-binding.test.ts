// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {createRenderPostgresBindingObserver} from './render-postgres-binding';

const token='fictional-operator-token-not-real';
const expected={entryId:'original',entryRevision:1,providerResource:'dpg-fictional-a',destination:{host:'source.invalid',port:5432,database:'fictional'}};
const metadata={id:expected.providerResource,owner:{id:'tea-fictional'},environmentId:'evm-fictional',role:'primary',status:'available',suspended:'not_suspended',databaseName:'fictional'};
const connections={password:'never-return-me',externalConnectionString:'postgresql://fixture:never-return-me@source.invalid/fictional',externalConnectionPoolString:'postgresql://fixture:never-return-me@pool.invalid:6432/fictional'};
const signal=new AbortController().signal;
function setup(meta:unknown=metadata,conn:unknown=connections){
    const fetchImpl=vi.fn(async(url:RequestInfo|URL)=>{
        const value=String(url).endsWith('/connection-info')?conn:meta;
        return Response.json(value);
    });
    const observe=createRenderPostgresBindingObserver({expected,workspaceId:'tea-fictional',environmentId:'evm-fictional',endpoint:'external',operatorToken:token,fetchImpl});
    return {observe,fetchImpl};
}
it('uses only the provisioned provider resource and returns the direct endpoint without credentials',async()=>{
    const f=setup(),result=await f.observe(signal);
    expect(result).toEqual({binding:'exclusive-direct',providerResource:expected.providerResource,destination:expected.destination});
    expect(JSON.stringify(result)).not.toContain('never-return-me');
    expect(f.fetchImpl.mock.calls.map(([url])=>url)).toEqual([
        'https://api.render.com/v1/postgres/dpg-fictional-a','https://api.render.com/v1/postgres/dpg-fictional-a/connection-info']);
});
it('refuses wrong owner, resource, environment, replica, status or default database before reading sensitive connection info',async()=>{
    for(const patch of [{id:'dpg-other'},{owner:{id:'tea-other'}},{environmentId:'evm-other'},{role:'replica'},
        {status:'maintenance_in_progress'},{suspended:'suspended'},{databaseName:'another'},{primaryPostgresID:'dpg-original'}]){
        const f=setup({...metadata,...patch});expect(await f.observe(signal)).toBeNull();expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    }
});
it('rejects wrong direct endpoint, pool collision, query override, and cancellation',async()=>{
    for(const patch of [
        {externalConnectionString:connections.externalConnectionString.replace('source.invalid','other.invalid')},
        {externalConnectionString:connections.externalConnectionString.replace('/fictional',':6432/fictional')},
        {externalConnectionString:connections.externalConnectionString+'?host=other.invalid'},
        {externalConnectionPoolString:connections.externalConnectionString},
        {externalConnectionString:'invalid'},
    ]){
        expect(await setup(metadata,{...connections,...patch}).observe(signal)).toBeNull();
    }
    const f=setup();expect(await f.observe(AbortSignal.abort())).toBeNull();expect(f.fetchImpl).not.toHaveBeenCalled();
});
