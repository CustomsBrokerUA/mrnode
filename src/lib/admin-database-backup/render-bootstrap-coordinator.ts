import 'server-only';
import {createHash,randomBytes} from 'node:crypto';
import type {createRenderSwitchClient} from './render-switch-client';
import type {PostgresRuntimeBootstrap} from './runtime-bootstrap';
import type {executeSwitchStep} from './switch-operator';
type Claim=Parameters<Parameters<typeof executeSwitchStep>[0]['perform']>[0];
type Client=ReturnType<typeof createRenderSwitchClient>;
/** Provider-specific composition. The caller has an independently pinned
 * service/workspace/artifact and holds exclusive provider access; target/old
 * role fences and actual process/worker count are read via trusted adapters.
 * No live provider calls are made by building this object. */
export function createRenderBootstrapCoordinator(input:{
    provider:Pick<Client,'listServiceInstances'|'readBootstrapToken'|'verifyProviderDeployment'|'isFreeService'>;
    registry:Pick<PostgresRuntimeBootstrap,'reserve'|'bindDeployment'>;
    serviceId:string;artifact:string;
    /** Trusted operator configuration only; never inferred from runtime text. */
    instanceIdentityMode?:'render-free-hibernate';
    /** Independently registered old token digest; no arbitrary current
     * environment accepted as known prior state. */
    expectedPreviousTokenDigest():Promise<string|null>;
    fences(originalId:string,targetId:string):Promise<boolean>;
    workers():Promise<number|null>;
}){
    return {
        async prepareBootstrap(claim:Claim){
            if(!['activate-target','rollback'].includes(claim.state.phase))return null;
            if(input.instanceIdentityMode==='render-free-hibernate'&&!await input.provider.isFreeService())return null;
            const targetId=claim.state.phase==='rollback'?claim.state.originalId:claim.state.targetId;
            if(!await input.fences(claim.state.originalId,claim.state.targetId)||await input.workers()!==0)return null;
            const previous=await input.provider.readBootstrapToken(),expected=await input.expectedPreviousTokenDigest();
            if(!expected||createHash('sha256').update(previous,'utf8').digest('hex')!==expected)return null;
            const prior=await input.provider.listServiceInstances(),next=randomBytes(32).toString('hex');
            if(!await input.registry.reserve({claimId:claim.claimId,operationId:claim.operationId,targetId,token:next,
                serviceId:input.serviceId,artifact:input.artifact,priorInstances:prior.map(x=>x.id)}))return null;
            return {previous,next};
        },
        bindBootstrap(claim:Claim,deploymentId:string){return input.registry.bindDeployment(claim.claimId,claim.operationId,deploymentId);},
        /** Requires exact prior deployment and target direction, pinned by
         * independent pending bootstrap lookup. Render's instance list itself
         * does not associate instance ID with deploy ID. */
        async observe(inputScope:{sourceId:string;targetId:string;deploymentId:string}){
            if(await input.provider.verifyProviderDeployment(inputScope)!=='live')return null;
            if(input.instanceIdentityMode==='render-free-hibernate'&&!await input.provider.isFreeService())return null;
            const instances=await input.provider.listServiceInstances(),fenced=await input.fences(inputScope.sourceId,inputScope.targetId),workerCount=await input.workers();
            if(workerCount===null)return null;
            return {deploymentId:inputScope.deploymentId,serviceId:input.serviceId,artifact:input.artifact,live:true,noCompetingDeployment:true,
                instances,oldWritesClosed:fenced,targetWritesClosed:fenced,workerCount,instanceIdentityMode:input.instanceIdentityMode};
        },
    };
}
