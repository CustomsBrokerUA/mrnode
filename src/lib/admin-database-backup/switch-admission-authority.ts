import 'server-only';
import type {SwitchIntent} from './catalog-policy';
import type {PostgresControlRegistry} from './control-registry';
import type {SwitchAdmissionResult} from './switch-admission-transport';
/** Hosted operator must be configured for verified runtime fencing, exact
 * service identity and supported deployment. Never activate via HTTP handler;
 * this only commits the durable operation for the independent worker. */
export function createSwitchAdmissionAuthority(input:{
    registry:Pick<PostgresControlRegistry,'startSwitchWithAuthority'>;
    deploymentSupported:boolean;expectedWorkerCount:0|1;
}){
    return async(intent:SwitchIntent,signal:AbortSignal):Promise<SwitchAdmissionResult>=>{
        if(!input.deploymentSupported||signal.aborted)return {status:'unavailable'};
        const result=await input.registry.startSwitchWithAuthority({intent,authorizedOwner:true,reauthenticated:true,
            deploymentSupported:input.deploymentSupported,expectedWorkerCount:input.expectedWorkerCount});
        if(result.decision==='ready')return {status:'accepted',operationId:result.operationId};
        if(result.decision==='needs-recovery-point'||result.decision==='needs-verified-restore'||result.decision==='stale')return {status:result.decision};
        return {status:'unavailable'};
    };
}
