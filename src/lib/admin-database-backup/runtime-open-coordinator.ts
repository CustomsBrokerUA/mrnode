import 'server-only';
import type {PostgresRuntimeBootstrap,BootstrapRequest} from './runtime-bootstrap';
import type {PostgresControlRegistry} from './control-registry';
import {runtimeBindingForNonce,matchesExpectedRuntimeUrl,type RecoveryLaunchChallenge,type RecoveryLaunchPermit} from './runtime-launch-gate';
import {issueRuntimeLaunchPermit} from './runtime-release-authority';
import {issueRuntimeTrafficPermit} from './runtime-traffic-authority';
import type {createRuntimeProofObserver,createRuntimePrivateReadyObserver,RuntimeProofExpected,RuntimePrivateReadyExpected} from './runtime-proof-observer';
import type {SignedRuntimeProof} from './runtime-proof-shared';
type Bound=NonNullable<Awaited<ReturnType<PostgresRuntimeBootstrap['readBound']>>>;
type OpenClaim=NonNullable<Awaited<ReturnType<PostgresControlRegistry['readOpenRuntimeClaim']>>>;
type LaunchObservation=Awaited<ReturnType<Parameters<typeof issueRuntimeLaunchPermit>[0]['observe']>>;
type TrafficObservation=Awaited<ReturnType<Parameters<typeof issueRuntimeTrafficPermit>[0]['observe']>>;
export type WaitingRuntime={bootstrap:BootstrapRequest;challenge:RecoveryLaunchChallenge};
/** The OPEN phase spans separate runtime requests. Durable claim and exact
 * launch/traffic reservations precede any external effect. No attempt to
 * complete from browser/runtime success claims; trusted independent adapter
 * must independently observe actual ingress and process/role readiness.
 * Ordinary pre-write rollback is allowed only with its exact durable owner
 * approval; an emergency release cannot use rollback. */
export function createRuntimeOpenCoordinator(input:{
    bootstrap:Pick<PostgresRuntimeBootstrap,'readBound'>;
    registry:Pick<PostgresControlRegistry,'read'|'inspectSwitchStep'|'claimSwitchStep'|'readOpenRuntimeClaim'|'reserveRuntimeLaunch'|'reserveRuntimeTraffic'|'verifyTargetAuthorizationAtOpen'|'verifyOriginalAuthorizationAtOpen'|'completeRuntimeOpenClaim'>;
    operatorPrivateKey:string;
    expectedRuntimeUrl(bound:Bound):Promise<string|null>;
    /** Independent adapter must hold exclusive access/role/provider authority. */
    observeBeforeLaunch(bound:Bound,signal?:AbortSignal):Promise<LaunchObservation>;
    openExactRuntimeRole(bound:Bound,claimId:string,signal?:AbortSignal):Promise<void>;
    observePrivateReady(bound:Bound,signal?:AbortSignal):Promise<TrafficObservation>;
    observeTrafficAdmitted(bound:Bound,signal?:AbortSignal):Promise<TrafficObservation&{trafficAdmitted:true}|null>;
    expectedPhysicalIdentity(bound:Bound,signal:AbortSignal):Promise<Pick<RuntimeProofExpected,'database'|'cluster'|'role'>|null>;
    observePrivateProof:ReturnType<typeof createRuntimePrivateReadyObserver>;
    observeRuntimeProof:ReturnType<typeof createRuntimeProofObserver>;
}){
    // The exact binding is deliberately lost on operator restart; never replay.
    let privateBinding:{claimId:string;operationId:string;revision:number;deploymentId:string;processNonce:string;launchNonce:string;databaseBinding:string}|null=null;
    const active=(signal?:AbortSignal)=>signal??new AbortController().signal;
    const sameBinding=(binding:NonNullable<typeof privateBinding>,claim:OpenClaim,bound:Bound)=>binding.claimId===claim.claimId&&
        binding.operationId===bound.operationId&&binding.revision===bound.revision&&binding.deploymentId===bound.deploymentId;
    async function expectedProof(bound:Bound,request:WaitingRuntime,url:string,signal?:AbortSignal):Promise<RuntimePrivateReadyExpected|null>{
        if(signal?.aborted||!/^[a-f0-9]{40}$/.test(request.bootstrap.artifact))return null;
        const physical=await input.expectedPhysicalIdentity(bound,active(signal));
        if(signal?.aborted||!physical||!physical.database||!physical.cluster||!physical.role)return null;
        return {...physical,serviceId:request.bootstrap.serviceId,instanceId:bound.instanceId,commit:request.bootstrap.artifact,
            databaseId:bound.databaseId,deploymentId:bound.deploymentId,runtimeDatabaseUrl:url};
    }
    function proofFresh(proof:SignedRuntimeProof|null){
        return !!proof&&Number.isSafeInteger(proof.issuedAtMs)&&proof.issuedAtMs<=Date.now()&&Date.now()-proof.issuedAtMs<=15000;
    }
    function proofMatches(proof:SignedRuntimeProof|null,expected:RuntimePrivateReadyExpected,processNonce?:string):proof is SignedRuntimeProof{
        return !!proof&&proof.version===1&&proofFresh(proof)&&/^[a-f0-9]{64}$/.test(proof.processNonce)&&
            (processNonce===undefined||proof.processNonce===processNonce)&&proof.instanceId===expected.instanceId&&
            proof.serviceId===expected.serviceId&&proof.commit===expected.commit&&proof.databaseId===expected.databaseId&&
            proof.database===expected.database&&proof.cluster===expected.cluster&&proof.role===expected.role&&proof.workerCount===0&&
            /^[a-f0-9]{64}$/.test(proof.nonce)&&/^[a-f0-9]{64}$/.test(proof.signature)&&
            proof.databaseBinding===runtimeBindingForNonce(proof.nonce,expected.runtimeDatabaseUrl);
    }
    async function authorized(bound:Bound,signal?:AbortSignal){
        if(signal?.aborted)return false;
        const ok=await (bound.phase==='open-original'?
            input.registry.verifyOriginalAuthorizationAtOpen(bound.operationId,bound.revision):
            input.registry.verifyTargetAuthorizationAtOpen(bound.operationId,bound.revision));
        return !signal?.aborted&&ok;
    }
    async function identity(request:WaitingRuntime,signal?:AbortSignal){
        if(signal?.aborted)return null;
        const bound=await input.bootstrap.readBound(request.bootstrap),c=request.challenge;
        if(signal?.aborted||!bound||bound.operationId!==c.operationId||bound.revision!==c.revision||bound.deploymentId!==c.deploymentId||
            bound.databaseId!==c.databaseId||bound.authSecretFingerprint!==c.authSecretFingerprint||request.bootstrap.installationId!==c.installationId)return null;
        return bound;
    }
    async function existing(request:WaitingRuntime,signal?:AbortSignal,knownBound?:Bound):Promise<{bound:Bound;claim:OpenClaim;url:string}|null>{
        const bound=knownBound??await identity(request,signal);if(!bound)return null;
        const claim=await input.registry.readOpenRuntimeClaim(request.challenge);
        if(!claim||claim.state.phase!==bound.phase||!await authorized(bound,signal))return null;
        const url=await input.expectedRuntimeUrl(bound);
        return !signal?.aborted&&url&&matchesExpectedRuntimeUrl(request.challenge,url)?{bound,claim,url}:null;
    }
    return {
        /** Read-only wait: runtime must not retry an ambiguous opening request. */
        async ready(request:WaitingRuntime,signal?:AbortSignal){
            try{
                const bound=await identity(request,signal);if(!bound)return false;
                const step=await input.registry.inspectSwitchStep(),url=await input.expectedRuntimeUrl(bound);
                return !signal?.aborted&&!!step&&step.operationId===bound.operationId&&step.state.revision===bound.revision&&step.state.phase===bound.phase&&step.state.expectedWorkerCount===0&&!step.claimed&&
                    !!url&&matchesExpectedRuntimeUrl(request.challenge,url)&&await authorized(bound,signal);
            }catch{return false;}
        },
        async launch(request:WaitingRuntime,signal?:AbortSignal):Promise<RecoveryLaunchPermit|null>{
            try{
                const bound=await identity(request,signal);
                if(!bound||!await authorized(bound,signal))return null;
                const step=await input.registry.inspectSwitchStep();
                if(signal?.aborted||!step||step.operationId!==bound.operationId||step.state.revision!==bound.revision||
                    step.state.phase!==bound.phase||step.state.expectedWorkerCount!==0||step.claimed)return null;
                const before=await input.observeBeforeLaunch(bound,signal);
                if(signal?.aborted||!before||before.databaseId!==bound.databaseId||before.deploymentId!==bound.deploymentId||
                    !before.exclusiveDirectBinding||!before.accessVerified||!before.oldRuntimeClosed||!before.targetRuntimeClosed||before.workerCount!==0)return null;
                const url=await input.expectedRuntimeUrl(bound);
                if(signal?.aborted||!url||!matchesExpectedRuntimeUrl(request.challenge,url))return null;
                const claimed=await input.registry.claimSwitchStep(bound.operationId,bound.revision);
                if(signal?.aborted||!claimed||claimed.state.phase!==bound.phase||claimed.state.expectedWorkerCount!==0||claimed.previousDeploymentId!==bound.deploymentId)return null;
                const claim={...claimed,operationId:bound.operationId};
                return issueRuntimeLaunchPermit({registry:input.registry,claim,installationId:request.challenge.installationId,challenge:request.challenge,
                    expectedRuntimeUrl:url,operatorPrivateKey:input.operatorPrivateKey,signal,
                    observe:async()=>await authorized(bound,signal)?input.observeBeforeLaunch(bound,signal):null,
                    openExactRuntimeRole:async()=>{
                        if(!await authorized(bound,signal))throw new Error('Access authority changed');
                        await input.openExactRuntimeRole(bound,claim.claimId,signal);
                    }});
            }catch{return null;}
        },
        async traffic(request:WaitingRuntime,signal?:AbortSignal):Promise<RecoveryLaunchPermit|null>{
            try{
                const exact=await existing(request,signal);
                if(signal?.aborted||!exact||exact.claim.trafficReserved||exact.claim.state.expectedWorkerCount!==0)return null;
                let nonce:string|null=null;
                const permit=await issueRuntimeTrafficPermit({registry:input.registry,claim:exact.claim,installationId:request.challenge.installationId,challenge:request.challenge,
                    expectedRuntimeUrl:exact.url,operatorPrivateKey:input.operatorPrivateKey,signal,
                    observe:async()=>{
                        if(!await authorized(exact.bound,signal))return null;
                        const o=await input.observePrivateReady(exact.bound,signal);
                        if(signal?.aborted||!o||o.databaseId!==exact.bound.databaseId||o.deploymentId!==exact.bound.deploymentId||
                            !o.exclusiveDirectBinding||!o.accessVerified||!o.oldRuntimeClosed||!o.targetRuntimeOpen||!o.privateRuntimeReady||o.workerCount!==0)return null;
                        const expected=await expectedProof(exact.bound,request,exact.url,signal);
                        if(signal?.aborted||!expected)return null;
                        const proof=await input.observePrivateProof(expected,active(signal));
                        if(signal?.aborted||!proofMatches(proof,expected,nonce??undefined))return null;
                        nonce=proof.processNonce;return o;
                    }});
                if(!permit||signal?.aborted||!nonce)return null;
                privateBinding={claimId:exact.claim.claimId,operationId:exact.bound.operationId,revision:exact.bound.revision,deploymentId:exact.bound.deploymentId,processNonce:nonce,
                    launchNonce:request.challenge.nonce,databaseBinding:request.challenge.databaseBinding};
                return permit;
            }catch{return null;}
        },
        async confirm(request:WaitingRuntime,signal?:AbortSignal):Promise<boolean>{
            try{
                const bound=await identity(request,signal);
                if(signal?.aborted||!bound||!privateBinding||privateBinding.operationId!==bound.operationId||privateBinding.revision!==bound.revision||
                    privateBinding.deploymentId!==bound.deploymentId||privateBinding.launchNonce!==request.challenge.nonce||
                    privateBinding.databaseBinding!==request.challenge.databaseBinding)return false;
                const binding=privateBinding;privateBinding=null;
                const exact=await existing(request,signal,bound);
                if(signal?.aborted||!exact?.claim.trafficReserved||exact.claim.state.expectedWorkerCount!==0||!sameBinding(binding,exact.claim,exact.bound))return false;
                const valid=(o:Awaited<ReturnType<typeof input.observeTrafficAdmitted>>)=>!!o&&o.databaseId===exact.bound.databaseId&&
                    o.deploymentId===exact.bound.deploymentId&&o.trafficAdmitted===true&&o.exclusiveDirectBinding===true&&o.accessVerified===true&&
                    o.oldRuntimeClosed===true&&o.targetRuntimeOpen===true&&o.privateRuntimeReady===true&&o.workerCount===0;
                if(!valid(await input.observeTrafficAdmitted(exact.bound,signal))||signal?.aborted)return false;
                const base=await expectedProof(exact.bound,request,exact.url,signal);
                if(signal?.aborted||!base)return false;
                const expected:RuntimeProofExpected={...base,processNonce:binding.processNonce};
                const proof=await input.observeRuntimeProof(expected,active(signal));
                if(signal?.aborted||!proofMatches(proof,expected,binding.processNonce))return false;
                if(!valid(await input.observeTrafficAdmitted(exact.bound,signal))||!await authorized(exact.bound,signal)||signal?.aborted||!proofFresh(proof))return false;
                const completed=await input.registry.completeRuntimeOpenClaim({claimId:exact.claim.claimId,challenge:request.challenge,
                    bootstrap:request.bootstrap,proofIssuedAtMs:proof.issuedAtMs,signal});
                return !signal?.aborted&&completed?.phase===(exact.bound.phase==='open-original'?'rolled-back':'done');
            }catch{return false;}
        },
    };
}
