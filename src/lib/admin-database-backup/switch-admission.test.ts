// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createSwitchAdmissionClient,createSwitchAdmissionOperatorHandler} from './switch-admission-transport';
import {createSwitchAdmissionAuthority} from './switch-admission-authority';
import {createSwitchAdmissionController} from './switch-admission-controller';
const installationId=randomUUID(),operationId=randomUUID(),operatorOrigin='https://operator.fixture.invalid',token='fixture-only-switch-token-0123456789abcdef';
const intent={fromId:'old',toId:'target',catalogRevision:2,toRevision:1,confirmation:'target'};
const state={phase:'freeze' as const,originalId:'old',activeId:'old',targetId:'target',revision:3,expectedWorkerCount:0 as const};
it('only exact intent enters independent operator; no browser proof or credentials accepted',async()=>{
    const startSwitchWithAuthority=vi.fn(async()=>({decision:'ready' as const,operationId,state}));
    const admit=createSwitchAdmissionAuthority({registry:{startSwitchWithAuthority},deploymentSupported:true,expectedWorkerCount:0});
    const handle=createSwitchAdmissionOperatorHandler({installationId,callerToken:token,admit});
    const client=createSwitchAdmissionClient({installationId,callerToken:token,operatorOrigin,fetchImpl:(u,i)=>handle(new Request(u,i))});
    const signal=new AbortController().signal;
    expect(await client(intent,signal)).toEqual({status:'accepted',operationId});
    expect(startSwitchWithAuthority).toHaveBeenCalledOnce();
    expect(await client({...intent,confirmation:'other'},signal)).toEqual({status:'unavailable'});
    expect(await client({...intent,providerUrl:'fake'} as typeof intent,signal)).toEqual({status:'unavailable'});
    expect(startSwitchWithAuthority).toHaveBeenCalledOnce();
});
it('cabinet returns only pending acknowledgement after exact independently committed operation',async()=>{
    const origin='https://app.fixture.invalid',owner={id:'fixture',email:'owner@example.invalid',sessionVersion:1};
    const read=vi.fn(async()=>({revision:3,operation:{id:operationId,state},catalog:{revision:2,activeDatabaseId:'old',entries:[]}}));
    const admit=vi.fn(async()=>({status:'accepted' as const,operationId}));
    const reauthenticate=vi.fn(async(input:any,dispatch:any)=>({status:'submitted' as const,result:await dispatch(input.command,owner)}));
    const handle=createSwitchAdmissionController({trustedOrigin:origin,readRegistry:{read},reauthenticate,admit});
    const request=()=>new Request(origin+'/switch',{method:'POST',headers:{Origin:origin,'content-type':'application/json'},body:JSON.stringify({intent,password:'fixture'})});
    const response=await handle(request());expect(response.status).toBe(202);expect(await response.json()).toEqual({status:'accepted'});
    expect(admit).toHaveBeenCalledWith(intent,expect.anything());
    read.mockResolvedValueOnce({revision:3,operation:{id:randomUUID(),state},catalog:{revision:2,activeDatabaseId:'old',entries:[]}});
    expect((await handle(request())).status).toBe(503);
});
