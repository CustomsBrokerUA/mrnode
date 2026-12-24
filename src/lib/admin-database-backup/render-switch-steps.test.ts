import {describe,expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {createRenderSwitchSteps} from './render-switch-steps';
import type {SwitchState} from './switch-state';
const claim=(phase:SwitchState['phase'])=>({operationId:'op',claimId:'claim',previousDeploymentId:'dep-one',state:{phase,originalId:'old',targetId:'new',revision:3,activeId:'old',expectedWorkerCount:0 as const}});
function fixture(state:'pending'|'live'|'failed'='live',workers:number|null=0){
    let oldClosed=false;
    const original={isClosed:vi.fn(async()=>oldClosed),close:vi.fn(async()=>{oldClosed=true;})};
    const target={isClosed:vi.fn(async()=>true),close:vi.fn(async()=>{})};
    const provider={activate:vi.fn(async()=>({deploymentId:'dep-one'})),verifyProviderDeployment:vi.fn(async()=>state)};
    const proof=vi.fn(async()=>true);
    const steps=createRenderSwitchSteps({originalId:'old',targetId:'new',original,target,provider,attestRuntimeBinding:proof,observeWorkerCount:async()=>workers});
    return {steps,original,target,provider,proof};
}
describe('Render closed-writes step adapter',()=>{
    it('freezes before activation, verifies provider and independent runtime binding, never opens writes',async()=>{
        const f=fixture();
        expect(await f.steps.perform(claim('activate-target'))).toBeNull();
        expect(await f.steps.perform(claim('freeze'))).toMatchObject({outcome:'frozen',observedDatabaseId:'old'});
        expect(await f.steps.perform(claim('activate-target'))).toMatchObject({outcome:'deployed',deploymentId:'dep-one',observedDatabaseId:'new'});
        expect(await f.steps.perform(claim('verify-target'))).toMatchObject({outcome:'verified',deploymentId:'dep-one'});
        expect(f.proof).toHaveBeenCalledWith('dep-one','new');
        expect(await f.steps.perform(claim('open-target'))).toBeNull();
        expect(f.provider.activate).toHaveBeenCalledTimes(1);
    });
    it('does not activate if an independently observed worker remains',async()=>{
        const f=fixture('live',1);
        expect(await f.steps.perform(claim('freeze'))).toBeNull();
        expect(await f.steps.perform(claim('activate-target'))).toBeNull();
        expect(f.provider.activate).not.toHaveBeenCalled();
    });
    it('does not close a target which was unexpectedly writable',async()=>{
        const f=fixture();f.target.isClosed.mockResolvedValue(false);
        expect(await f.steps.perform(claim('freeze'))).toBeNull();
        expect(f.original.close).not.toHaveBeenCalled();
        expect(f.target.close).not.toHaveBeenCalled();
    });
    it('provider live alone cannot create verified receipt',async()=>{
        const f=fixture();await f.steps.perform(claim('freeze'));
        f.proof.mockResolvedValue(false);
        expect(await f.steps.perform(claim('verify-target'))).toBeNull();
    });
    it('offers a read-only pending check before claiming verification',async()=>{
        const f=fixture('pending');await f.steps.perform(claim('freeze'));
        expect(await f.steps.checkProviderBeforeVerify(claim('verify-target').state,'dep-one')).toBe('pending');
        expect(f.proof).not.toHaveBeenCalled();
        expect(await f.steps.perform(claim('verify-target'))).toBeNull();
    });
    it('reports definitive provider failure only with both closures',async()=>{
        const f=fixture('failed');await f.steps.perform(claim('freeze'));
        expect(await f.steps.perform(claim('verify-target'))).toMatchObject({outcome:'definitive-failure',originalWritesClosed:true,targetWritesClosed:true});
        f.target.isClosed.mockResolvedValue(false);
        expect(await f.steps.perform(claim('verify-target'))).toBeNull();
    });
    it('uses the reverse exact deployment only for separately authorized rollback',async()=>{
        const f=fixture();await f.steps.perform(claim('freeze'));
        expect(await f.steps.perform(claim('rollback'))).toMatchObject({outcome:'deployed',observedDatabaseId:'old'});
        expect(f.provider.activate).toHaveBeenCalledWith({sourceId:'new',targetId:'old'});
        expect(await f.steps.perform(claim('verify-original'))).toMatchObject({outcome:'verified',observedDatabaseId:'old'});
        expect(await f.steps.perform(claim('open-original'))).toBeNull();
    });
});

it('emergency adapter never calls lost source database, requires exact rotation and positive provider fence, refuses rollback',async()=>{
    const original={isClosed:vi.fn(async()=>{throw Error('old source is gone');}),close:vi.fn(async()=>{throw Error('old source is gone');})},
        target={isClosed:vi.fn(async()=>true),close:vi.fn(async()=>{})},
        provider={activate:vi.fn(async()=>({deploymentId:'dep-one'})),verifyProviderDeployment:vi.fn(async()=> 'live' as const)};
    const sourceFenced=vi.fn(async()=>true),rotation={previousFingerprint:'a'.repeat(64),nextSecret:'B'.repeat(43),nextFingerprint:'b'.repeat(64)};
    const steps=createRenderSwitchSteps({originalId:'old',targetId:'new',original,target,provider,attestRuntimeBinding:async()=>true,observeWorkerCount:async()=>0,
        prepareBootstrap:async()=>({previous:'a'.repeat(64),next:'c'.repeat(64)}),bindBootstrap:async()=>true,
        emergency:{sourceFenced,prepareAuthRotation:async()=>rotation,expectedAuthFingerprint:async()=>rotation.nextFingerprint}});
    const emergency=(phase:SwitchState['phase'])=>{const c=claim(phase);return {...c,state:{...c.state,emergencyReleaseId:'fixture-release'}};};
    sourceFenced.mockResolvedValue(false);
    expect(await steps.perform(emergency('freeze'))).toBeNull();expect(await steps.perform(emergency('activate-target'))).toBeNull();
    sourceFenced.mockResolvedValue(true);
    expect(await steps.perform(emergency('freeze'))).toMatchObject({outcome:'frozen'});
    expect(await steps.perform(emergency('activate-target'))).toMatchObject({outcome:'deployed'});
    expect(provider.activate).toHaveBeenCalledWith(expect.objectContaining({authRotation:rotation}));
    expect(await steps.perform(emergency('verify-target'))).toMatchObject({outcome:'verified'});
    expect(provider.verifyProviderDeployment).toHaveBeenCalledWith(expect.objectContaining({authSecretFingerprint:rotation.nextFingerprint}));
    expect(await steps.perform(emergency('rollback'))).toBeNull();
    expect(original.close).not.toHaveBeenCalled();expect(original.isClosed).not.toHaveBeenCalled();
});
