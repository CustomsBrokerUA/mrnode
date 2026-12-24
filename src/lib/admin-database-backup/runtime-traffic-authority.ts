import 'server-only';
import {createPrivateKey,sign} from 'node:crypto';
import {recoveryTrafficPermitBytes} from './runtime-traffic-gate';
import {matchesExpectedRuntimeUrl,type RecoveryLaunchChallenge,type RecoveryLaunchPermit} from './runtime-launch-gate';
import type {PostgresControlRegistry} from './control-registry';
import type {executeSwitchStep} from './switch-operator';
type Claim=Parameters<Parameters<typeof executeSwitchStep>[0]['perform']>[0];
type Observation={deploymentId:string;databaseId:string;exclusiveDirectBinding:boolean;accessVerified:boolean;
    oldRuntimeClosed:boolean;targetRuntimeOpen:boolean;privateRuntimeReady:boolean;workerCount:number};
/** Separate one-time traffic signature: loopback launch is not public
 * authorization. Observe actual provider identity, private child readiness,
 * active write role and old role closure independently before AND after claim.
 * Operator must hold exclusive provider/access authority through admission. */
export async function issueRuntimeTrafficPermit(input:{
    registry:Pick<PostgresControlRegistry,'reserveRuntimeTraffic'>;claim:Claim;installationId:string;
    challenge:RecoveryLaunchChallenge;expectedRuntimeUrl:string;operatorPrivateKey:string;
    signal?:AbortSignal;
    observe():Promise<Observation|null>;
}):Promise<RecoveryLaunchPermit|null>{
    try{
        const canceled=()=>input.signal?.aborted===true;
        if(canceled())return null;
        const c=Object.freeze({...input.challenge}),{claim}=input,state=claim.state;
        if(state.phase!=='open-target'&&state.phase!=='open-original')return null;
        const expected=state.phase==='open-target'?state.targetId:state.originalId;
        if(!claim.previousDeploymentId||state.activeId!==expected||c.databaseId!==expected||c.installationId!==input.installationId||
            c.operationId!==claim.operationId||c.revision!==state.revision||c.deploymentId!==claim.previousDeploymentId||
            !matchesExpectedRuntimeUrl(c,input.expectedRuntimeUrl))return null;
        const key=createPrivateKey(input.operatorPrivateKey);
        if(key.asymmetricKeyType!=='ed25519')return null;
        const valid=(o:Observation|null)=>o?.deploymentId===c.deploymentId&&o.databaseId===expected&&o.exclusiveDirectBinding===true&&
            o.accessVerified===true&&o.oldRuntimeClosed===true&&o.targetRuntimeOpen===true&&o.privateRuntimeReady===true&&o.workerCount===state.expectedWorkerCount;
        if(!valid(await input.observe())||canceled())return null;
        if(canceled()||!await input.registry.reserveRuntimeTraffic(claim.claimId,c)||canceled())return null;
        if(!valid(await input.observe())||canceled())return null;
        const expiresAt=Date.now()+15000;
        return {expiresAt,signature:sign(null,recoveryTrafficPermitBytes(c,expiresAt),key).toString('base64')};
    }catch{return null;}
}
