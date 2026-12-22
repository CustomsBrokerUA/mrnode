import 'server-only';
import type {PostgresRuntimeBootstrap,BootstrapRequest} from './runtime-bootstrap';
import type {PostgresControlRegistry} from './control-registry';
import {matchesExpectedRuntimeUrl,type RecoveryLaunchChallenge,type RecoveryLaunchPermit} from './runtime-launch-gate';
import {issueRuntimeLaunchPermit} from './runtime-release-authority';
import {issueRuntimeTrafficPermit} from './runtime-traffic-authority';
type Bound=NonNullable<Awaited<ReturnType<PostgresRuntimeBootstrap['readBound']>>>;
type OpenClaim=NonNullable<Awaited<ReturnType<PostgresControlRegistry['readOpenRuntimeClaim']>>>;
type LaunchObservation=Awaited<ReturnType<Parameters<typeof issueRuntimeLaunchPermit>[0]['observe']>>;
type TrafficObservation=Awaited<ReturnType<Parameters<typeof issueRuntimeTrafficPermit>[0]['observe']>>;
export type WaitingRuntime={bootstrap:BootstrapRequest;challenge:RecoveryLaunchChallenge};
/** The OPEN phase spans separate runtime requests. Durable claim and exact
 * launch/traffic reservations precede any external effect. No attempt to
 * complete from browser/runtime success claims; trusted independent adapter
 * must independently observe actual ingress and process/role readiness.
 * Rollback opening is deliberately excluded; requires separate authorization. */
export function createRuntimeOpenCoordinator(input:{
    bootstrap:Pick<PostgresRuntimeBootstrap,'readBound'>;
    registry:Pick<PostgresControlRegistry,'read'|'inspectSwitchStep'|'claimSwitchStep'|'readOpenRuntimeClaim'|'reserveRuntimeLaunch'|'reserveRuntimeTraffic'|'verifyTargetAuthorizationAtOpen'|'completeClaimedSwitchStep'>;
    operatorPrivateKey:string;
    expectedRuntimeUrl(bound:Bound):Promise<string|null>;
    /** Independent adapter must hold exclusive access/role/provider authority. */
    observeBeforeLaunch(bound:Bound):Promise<LaunchObservation>;
    openExactRuntimeRole(bound:Bound,claimId:string):Promise<void>;
    observePrivateReady(bound:Bound):Promise<TrafficObservation>;
    observeTrafficAdmitted(bound:Bound):Promise<TrafficObservation&{trafficAdmitted:true}|null>;
}){
    async function identity(request:WaitingRuntime){
        const bound=await input.bootstrap.readBound(request.bootstrap),c=request.challenge;
        if(!bound||bound.operationId!==c.operationId||bound.revision!==c.revision||bound.deploymentId!==c.deploymentId||
            bound.databaseId!==c.databaseId||bound.authSecretFingerprint!==c.authSecretFingerprint||request.bootstrap.installationId!==c.installationId)return null;
        return bound;
    }
    async function existing(request:WaitingRuntime):Promise<{bound:Bound;claim:OpenClaim;url:string}|null>{
        const bound=await identity(request);if(!bound)return null;
        const claim=await input.registry.readOpenRuntimeClaim(request.challenge);
        if(!claim||!await input.registry.verifyTargetAuthorizationAtOpen(bound.operationId,bound.revision))return null;
        const url=await input.expectedRuntimeUrl(bound);
        return url&&matchesExpectedRuntimeUrl(request.challenge,url)?{bound,claim,url}:null;
    }
    return {
        /** Read-only wait: runtime must not retry an ambiguous opening request. */
        async ready(request:WaitingRuntime){
            try{
                const bound=await identity(request);if(!bound)return false;
                const step=await input.registry.inspectSwitchStep(),url=await input.expectedRuntimeUrl(bound);
                return !!step&&step.operationId===bound.operationId&&step.state.revision===bound.revision&&!step.claimed&&
                    !!url&&matchesExpectedRuntimeUrl(request.challenge,url)&&await input.registry.verifyTargetAuthorizationAtOpen(bound.operationId,bound.revision);
            }catch{return false;}
        },
        async launch(request:WaitingRuntime):Promise<RecoveryLaunchPermit|null>{
            try{
                const bound=await identity(request);
                if(!bound||!await input.registry.verifyTargetAuthorizationAtOpen(bound.operationId,bound.revision))return null;
                const before=await input.observeBeforeLaunch(bound);
                if(!before||before.databaseId!==bound.databaseId||before.deploymentId!==bound.deploymentId||
                    !before.exclusiveDirectBinding||!before.accessVerified||!before.oldRuntimeClosed||!before.targetRuntimeClosed||before.workerCount!==0)return null;
                const url=await input.expectedRuntimeUrl(bound);
                if(!url||!matchesExpectedRuntimeUrl(request.challenge,url))return null;
                const claimed=await input.registry.claimSwitchStep(bound.operationId,bound.revision);
                if(!claimed||claimed.state.phase!=='open-target'||claimed.previousDeploymentId!==bound.deploymentId)return null;
                const claim={...claimed,operationId:bound.operationId};
                return issueRuntimeLaunchPermit({registry:input.registry,claim,installationId:request.challenge.installationId,challenge:request.challenge,
                    expectedRuntimeUrl:url,operatorPrivateKey:input.operatorPrivateKey,
                    observe:async()=>await input.registry.verifyTargetAuthorizationAtOpen(bound.operationId,bound.revision)?input.observeBeforeLaunch(bound):null,
                    openExactRuntimeRole:async()=>{
                        if(!await input.registry.verifyTargetAuthorizationAtOpen(bound.operationId,bound.revision))throw new Error('Access authority changed');
                        await input.openExactRuntimeRole(bound,claim.claimId);
                    }});
            }catch{return null;}
        },
        async traffic(request:WaitingRuntime):Promise<RecoveryLaunchPermit|null>{
            try{
                const exact=await existing(request);if(!exact||exact.claim.trafficReserved)return null;
                return issueRuntimeTrafficPermit({registry:input.registry,claim:exact.claim,installationId:request.challenge.installationId,challenge:request.challenge,
                    expectedRuntimeUrl:exact.url,operatorPrivateKey:input.operatorPrivateKey,
                    observe:async()=>await input.registry.verifyTargetAuthorizationAtOpen(exact.bound.operationId,exact.bound.revision)?input.observePrivateReady(exact.bound):null});
            }catch{return null;}
        },
        async confirm(request:WaitingRuntime):Promise<boolean>{
            try{
                const exact=await existing(request);if(!exact?.claim.trafficReserved)return false;
                const o=await input.observeTrafficAdmitted(exact.bound);
                if(!o||o.databaseId!==exact.bound.databaseId||o.deploymentId!==exact.bound.deploymentId||o.trafficAdmitted!==true||
                    !o.exclusiveDirectBinding||!o.accessVerified||!o.oldRuntimeClosed||!o.targetRuntimeOpen||!o.privateRuntimeReady||
                    o.workerCount!==exact.claim.state.expectedWorkerCount)return false;
                return (await input.registry.completeClaimedSwitchStep(exact.bound.operationId,exact.claim.claimId,{
                    revision:exact.bound.revision,type:'writes-enabled',observedDatabaseId:exact.bound.databaseId,workerCount:o.workerCount,
                },exact.bound.deploymentId))?.phase==='done';
            }catch{return false;}
        },
    };
}
