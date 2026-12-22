// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {createRenderBootstrapCoordinator} from './render-bootstrap-coordinator';
const prior='a'.repeat(64),artifact='b'.repeat(40),serviceId='srv-fixture',claim={operationId:'fixture',claimId:'claim',
    state:{phase:'activate-target' as const,originalId:'source',targetId:'target',activeId:'source',revision:2,expectedWorkerCount:0 as const},previousDeploymentId:null};
it('reserves new secret hash scope only from exact previous token and actual prior instances',async()=>{
    const priorInstances=[{id:'old',createdAtMs:1,ready:true}];
    const provider={readBootstrapToken:vi.fn(async()=>prior),listServiceInstances:vi.fn(async()=>priorInstances),verifyProviderDeployment:vi.fn(async()=>'live' as const)};
    const registry={reserve:vi.fn(async()=>true),bindDeployment:vi.fn(async()=>true)};
    const expectedPreviousTokenDigest=vi.fn(async()=>createHash('sha256').update(prior).digest('hex'));
    const fences=vi.fn(async()=>true),workers=vi.fn(async()=>0);
    const coordinator=createRenderBootstrapCoordinator({provider,registry,serviceId,artifact,expectedPreviousTokenDigest,fences,workers});
    const prepared=await coordinator.prepareBootstrap(claim);expect(prepared?.previous).toBe(prior);expect(prepared?.next).toMatch(/^[a-f0-9]{64}$/);
    expect(registry.reserve).toHaveBeenCalledWith(expect.objectContaining({claimId:'claim',targetId:'target',token:prepared?.next,priorInstances:['old']}));
    expectedPreviousTokenDigest.mockResolvedValueOnce('c'.repeat(64));expect(await coordinator.prepareBootstrap(claim)).toBeNull();
    fences.mockResolvedValueOnce(false);expect(await coordinator.prepareBootstrap(claim)).toBeNull();
    expect(registry.reserve).toHaveBeenCalledOnce();
    expect(await coordinator.bindBootstrap(claim,'dep-fixture')).toBe(true);
});
