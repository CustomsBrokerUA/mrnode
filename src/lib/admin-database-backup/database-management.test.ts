// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createDatabaseManagementClient,createDatabaseManagementOperatorHandler} from './database-management-transport';
import {createDatabaseManagementController} from './database-management-controller';
const installationId=randomUUID(),deletionId=randomUUID(),token='fixture-management-only-0123456789abcdef',operatorOrigin='https://operator.fixture.invalid';
const deleteCommand={kind:'delete' as const,databaseId:'unused',databaseRevision:2,catalogRevision:2,confirmation:'unused'};
const owner={id:'owner',email:'owner@example.invalid',sessionVersion:1};
it('only the configured independent owner gets a management command; no provider identity passed to operator',async()=>{
    const admitDeletion=vi.fn(async()=>({decision:'allowed' as const,deletionId})),makeActivePermanentWithAuthority=vi.fn(async()=>({decision:'unavailable' as const}));
    const handle=createDatabaseManagementOperatorHandler({installationId,ownerId:owner.id,callerToken:token,registry:{admitDeletion,makeActivePermanentWithAuthority}});
    const manage=createDatabaseManagementClient({installationId,callerToken:token,operatorOrigin,fetchImpl:(url,init)=>handle(new Request(url,init))});
    const signal=new AbortController().signal;
    expect(await manage(owner.id,deleteCommand,signal)).toEqual({status:'deletion-started'});
    expect(admitDeletion).toHaveBeenCalledWith({intent:{databaseId:'unused',databaseRevision:2,catalogRevision:2,confirmation:'unused'},actorId:owner.id,authorizedOwner:true,reauthenticated:true});
    expect(await manage('other',deleteCommand,signal)).toEqual({status:'unavailable'});
    expect(await manage(owner.id,{...deleteCommand,confirmation:'wrong'},signal)).toEqual({status:'unavailable'});
    expect(admitDeletion).toHaveBeenCalledOnce();
});
it('owner route never calls deletion complete; requires exact deleting state in independent catalog',async()=>{
    const origin='https://app.fixture.invalid',catalog={revision:3,activeDatabaseId:'source',entries:[{id:'unused',state:'deleting' as const,managed:true,retentionHold:false,revision:3,label:'Unused'}]};
    const manage=vi.fn(async()=>({status:'deletion-started' as const}));
    const read=vi.fn(async()=>({revision:3,catalog,operation:null}));
    const reauthenticate=vi.fn(async(input:any,dispatch:any)=>({status:'submitted' as const,result:await dispatch(input.command,owner)}));
    const handler=createDatabaseManagementController({trustedOrigin:origin,readRegistry:{read},manage,reauthenticate});
    const request=()=>new Request(origin+'/manage',{method:'POST',headers:{Origin:origin,'content-type':'application/json'},body:JSON.stringify({command:deleteCommand,password:'fake'})});
    const response=await handler(request());expect(response.status).toBe(202);expect(await response.json()).toEqual({status:'deletion-started'});
    read.mockResolvedValueOnce({revision:3,catalog:{...catalog,activeDatabaseId:'unused'},operation:null});
    expect((await handler(request())).status).toBe(503);
});
