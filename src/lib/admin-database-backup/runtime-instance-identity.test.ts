// @vitest-environment node
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {issueRuntimeBootstrap,renderFreeHibernateProviderId,verifyRuntimeBootstrap,type BootstrapRequest} from './runtime-bootstrap';
const serviceId='srv-fixture',apiId=serviceId+'-zlkxf',runtimeId=serviceId+'-hibernate-77db67ddf5-zlkxf',oldApi=serviceId+'-lqrn2';
const artifact='a'.repeat(40),deploymentId='dep-fixture';
function fixture(){
    const request:BootstrapRequest={installationId:randomUUID(),operationId:randomUUID(),serviceId,instanceId:runtimeId,artifact,token:'a'.repeat(64),nonce:'b'.repeat(64),databaseBinding:'c'.repeat(64)};
    const pending={claim_id:randomUUID(),operation_id:request.operationId!,target_id:'target',service_id:serviceId,expected_artifact:artifact,prior_instances:[oldApi],created_at:new Date(Date.now()-1000),expires_at:new Date(Date.now()+10000),deployment_id:deploymentId,instance_id:null,verifyRevision:3};
    const registry={pending:vi.fn(async()=>pending),consume:vi.fn(async()=>true)};
    const keys=generateKeyPairSync('ed25519');
    const observation={deploymentId,serviceId,artifact,live:true,noCompetingDeployment:true,instances:[{id:apiId,createdAtMs:Date.now(),ready:true}],oldWritesClosed:true,targetWritesClosed:true,workerCount:0,instanceIdentityMode:'render-free-hibernate' as const};
    const observe=vi.fn(async()=>observation);
    const issue=(r=request)=>issueRuntimeBootstrap({registry,request:r,operatorPrivateKey:keys.privateKey.export({type:'pkcs8',format:'pem'}).toString(),expectedDatabaseBinding:async()=>request.databaseBinding,observe});
    return {request,pending,registry,keys,observation,observe,issue};
}
describe('Render Free observed hibernate instance alias',()=>{
    it('maps only exact service prefix, bounded variable hex segment and five-character pod suffix',()=>{
        expect(renderFreeHibernateProviderId(serviceId,runtimeId)).toBe(apiId);
        expect(renderFreeHibernateProviderId(serviceId,serviceId+'-hibernate-c984497bd-lqrn2')).toBe(oldApi);
        for(const hash of ['a','77db67d','77db67dd','77db67ddf','77db67ddf5'])expect(renderFreeHibernateProviderId(serviceId,serviceId+'-hibernate-'+hash+'-zlkxf')).toBe(apiId);
        for(const bad of ['srv-other-hibernate-77db67ddf5-zlkxf',serviceId+'-worker-77db67ddf5-zlkxf',serviceId+'-hibernate--zlkxf',serviceId+'-hibernate-77db67ddf55-zlkxf',serviceId+'-hibernate-77db67ddf5-extra-zlkxf',serviceId+'-hibernate-77db67ddf5-zlkxf-tail',serviceId+'-hibernate-77DB67DDF5-zlkxf',serviceId+'-hibernate-77db67ddf5-ZLKXF',runtimeId+'\n',runtimeId+'\r'])expect(renderFreeHibernateProviderId(serviceId,bad)).toBeNull();
    });
    it('issues a literal raw-instance signature only after independently verified exact Free alias',async()=>{
        const f=fixture();const result=await f.issue();expect(result?.instanceId).toBe(runtimeId);expect(f.registry.consume).toHaveBeenCalledOnce();
        expect(verifyRuntimeBootstrap({result:result!,request:f.request,operatorPublicKey:f.keys.publicKey})).toBe(true);
        expect(verifyRuntimeBootstrap({result:result!,request:{...f.request,instanceId:serviceId+'-hibernate-aaaaaaaaa-zlkxf'},operatorPublicKey:f.keys.publicKey})).toBe(false);
        expect(verifyRuntimeBootstrap({result:result!,request:{...f.request,instanceId:serviceId+'-hibernate-77db67ddf5-abcde'},operatorPublicKey:f.keys.publicKey})).toBe(false);
    });
    it('does not enable alias by default, but preserves exact ID comparisons',async()=>{
        const f=fixture();f.observe.mockResolvedValue({...f.observation,instanceIdentityMode:undefined as never});
        expect(await f.issue()).toBeNull();expect(f.registry.consume).not.toHaveBeenCalled();
        expect(await f.issue({...f.request,instanceId:apiId})).not.toBeNull();
    });
    it('refuses prior API ID even when raw differs and refuses duplicate or stale/foreign observations',async()=>{
        const old=fixture();old.pending.prior_instances=[apiId];expect(await old.issue()).toBeNull();expect(old.registry.consume).not.toHaveBeenCalled();
        for(const patch of [
            {instances:[...old.observation.instances,{id:oldApi,createdAtMs:Date.now(),ready:true}]},
            {instances:[{id:apiId,createdAtMs:0,ready:true}]},{instances:[{id:apiId,createdAtMs:Date.now(),ready:false}]},
            {serviceId:'srv-foreign'},{deploymentId:'dep-foreign'},{targetWritesClosed:false},{workerCount:1},
        ]){const f=fixture();f.observe.mockResolvedValue({...f.observation,...patch});expect(await f.issue()).toBeNull();expect(f.registry.consume).not.toHaveBeenCalled();}
    });
    it('rechecks identity after durable consume and fails closed if instance changed',async()=>{
        const f=fixture();f.observe.mockResolvedValueOnce(f.observation).mockResolvedValueOnce({...f.observation,instances:[{id:serviceId+'-abcde',createdAtMs:Date.now(),ready:true}]});
        expect(await f.issue()).toBeNull();expect(f.registry.consume).toHaveBeenCalledOnce();
    });
});
