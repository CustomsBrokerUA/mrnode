import 'server-only';
import type { executeSwitchStep, SwitchStepReceipt } from './switch-operator';
import type { createRenderSwitchClient } from './render-switch-client';
import type { createPostgresRuntimeFence } from './postgres-runtime-fence';

type Claim = Parameters<Parameters<typeof executeSwitchStep>[0]['perform']>[0];
type Fence = ReturnType<typeof createPostgresRuntimeFence>;
type Client = Pick<ReturnType<typeof createRenderSwitchClient>,'activate'|'verifyProviderDeployment'>;

/** Trusted composition for the closed-writes portion of the switch. It is
 * intentionally not a public route or the complete operator. The independent
 * process/physical identity attestations must be implemented for a deployment
 * before it may produce a verified receipt. It never opens write access. */
export function createRenderSwitchSteps(input:{
    originalId:string; targetId:string;
    original: Fence; target: Fence; provider:Client;
    /** Independently attest all workers stopped, not number of DB sessions. */
    observeWorkerCount():Promise<number|null>;
    /** Prove the exact live deployment is actually wired to the expected
     * database with its write role still closed. Not a public health response. */
    attestRuntimeBinding(deploymentId:string,databaseId:string):Promise<boolean>;
    /** Hosted adapter must configure both functions, reserve a fresh token
     * hash and capture prior instances before deployment. */
    prepareBootstrap?(claim:Claim):Promise<{previous:string;next:string}|null>;
    bindBootstrap?(claim:Claim,deploymentId:string):Promise<boolean>;
    /** Independent current provider closure/secret preparation; only for
     * the exact emergency release. Never call the lost source DB. */
    emergency?:{
        sourceFenced(releaseId:string):Promise<boolean>;
        prepareAuthRotation(claim:Claim):Promise<{previousFingerprint:string;nextSecret:string;nextFingerprint:string}|null>;
        expectedAuthFingerprint(releaseId:string):Promise<string|null>;
    };
}){
    const {originalId,targetId}=input;
    if(!originalId || !targetId || originalId===targetId || !!input.prepareBootstrap!==!!input.bindBootstrap)throw new Error('Invalid switch scope');
    async function closed(state:Claim['state']){return (state.emergencyReleaseId?await input.emergency?.sourceFenced(state.emergencyReleaseId)===true:await input.original.isClosed()===true) &&
        await input.target.isClosed()===true && await input.observeWorkerCount()===0;}
    function receipt(claim:Claim,outcome:SwitchStepReceipt['outcome'],observedDatabaseId:string,deploymentId:string|null):SwitchStepReceipt{
        return {operationId:claim.operationId,claimId:claim.claimId,revision:claim.state.revision,phase:claim.state.phase,
            outcome,observedDatabaseId,deploymentId,originalWritesClosed:true,targetWritesClosed:true,workerCount:0};
    }
    function within(claim:Claim){return claim.state.originalId===originalId && claim.state.targetId===targetId;}
    return {
        /** Read-only, run BEFORE obtaining the durable verify claim. Pending
         * Deploys are not failures and must not consume that claim. */
        async checkProviderBeforeVerify(state:Claim['state'],deploymentId:string):Promise<'pending'|'live'|'failed'>{
            if(state.originalId!==originalId || state.targetId!==targetId || !['verify-target','verify-original'].includes(state.phase) ||
                !await closed(state))throw new Error('Render verification unavailable');
            const reverse=state.phase==='verify-original';
            if(state.emergencyReleaseId&&reverse)throw new Error('Emergency rollback unavailable');
            const fingerprint=state.emergencyReleaseId?await input.emergency?.expectedAuthFingerprint(state.emergencyReleaseId):null;
            if(state.emergencyReleaseId&&!fingerprint)throw new Error('Emergency secret not verified');
            return input.provider.verifyProviderDeployment({sourceId:reverse?targetId:originalId,targetId:reverse?originalId:targetId,deploymentId,...(fingerprint?{authSecretFingerprint:fingerprint}:{})});
        },
        async perform(claim:Claim):Promise<SwitchStepReceipt|null>{
            if(!within(claim))return null;
            try{
                const phase=claim.state.phase;
                if(claim.state.emergencyReleaseId&&(!input.emergency||['rollback','verify-original','open-original'].includes(phase)))return null;
                if(phase==='freeze'){
                    if(!await input.target.isClosed())return null;
                    if(!claim.state.emergencyReleaseId)await input.original.close();
                    return await closed(claim.state) ? receipt(claim,'frozen',originalId,null):null;
                }
                if(!await closed(claim.state))return null;
                if(phase==='activate-target'||phase==='rollback'){
                    const reverse=phase==='rollback';
                    const bootstrap=input.prepareBootstrap?await input.prepareBootstrap(claim):undefined;
                    if(input.prepareBootstrap&&!bootstrap)return null;
                    const rotation=claim.state.emergencyReleaseId?await input.emergency?.prepareAuthRotation(claim):null;
                    if(claim.state.emergencyReleaseId&&(!rotation||!bootstrap||rotation.nextFingerprint!==await input.emergency?.expectedAuthFingerprint(claim.state.emergencyReleaseId)))return null;
                    const result=await input.provider.activate({sourceId:reverse?targetId:originalId,targetId:reverse?originalId:targetId,...(bootstrap?{bootstrap}:{}),...(rotation?{authRotation:rotation}:{})});
                    if(input.bindBootstrap&&!await input.bindBootstrap(claim,result.deploymentId))return null;
                    return await closed(claim.state)?receipt(claim,'deployed',reverse?originalId:targetId,result.deploymentId):null;
                }
                if(phase==='verify-target'||phase==='verify-original'){
                    const deploymentId=claim.previousDeploymentId;
                    if(!deploymentId)return null;
                    const reverse=phase==='verify-original', to=reverse?originalId:targetId, from=reverse?targetId:originalId;
                    const fingerprint=claim.state.emergencyReleaseId?await input.emergency?.expectedAuthFingerprint(claim.state.emergencyReleaseId):null;
                    if(claim.state.emergencyReleaseId&&!fingerprint)return null;
                    const result=await input.provider.verifyProviderDeployment({sourceId:from,targetId:to,deploymentId,...(fingerprint?{authSecretFingerprint:fingerprint}:{})});
                    // A provider failure alone does not prove that a rollback
                    // is safe; the independent fences must still be observed.
                    if(result==='failed')return await closed(claim.state)?receipt(claim,'definitive-failure',to,deploymentId):null;
                    if(result!=='live'||!await input.attestRuntimeBinding(deploymentId,to)||!await closed(claim.state))return null;
                    return receipt(claim,'verified',to,deploymentId);
                }
                // Even a correctly verified deployment is not authorization to open
                // writes. That guarded adapter and actual hosted runtime proof
                // are separate work.
                return null;
            }catch{return null;}
        }
    };
}
