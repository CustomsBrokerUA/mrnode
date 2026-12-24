// @vitest-environment node
import {randomUUID,generateKeyPairSync,randomBytes} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {executeSwitchStep} from './switch-operator';
import {PostgresRuntimeBootstrap,createRenderBootstrapRequest} from './runtime-bootstrap';
import {createRuntimeBootstrapHandler,createRuntimeBootstrapClient} from './runtime-bootstrap-transport';
import {createRuntimeOpenClient,createRuntimeOpenHandler} from './runtime-open-transport';
import {createRuntimeOpenCoordinator} from './runtime-open-coordinator';
import {createRuntimePrivateReadyObserver,createRuntimeProofObserver} from './runtime-proof-observer';
import {makeRuntimeProof,type ProofConfig} from './runtime-proof-shared';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';
import {runtimeBindingForNonce,createRecoveryLaunchGate} from './runtime-launch-gate';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
it.runIf(enabled)('bootstrap binds one fresh instance to actual durable provider deployment claim, refuses old or concurrent instances',async()=>{
    const url=(role:string)=>'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control';
    const admin=new PrismaClient({datasources:{db:{url:url('qaprovision')}}}),op=new PrismaClient({datasources:{db:{url:url('qa_switch')}}});
    const installationId=randomUUID(),registry=new PostgresControlRegistry(op,installationId),bootstrap=new PostgresRuntimeBootstrap(op,installationId);
    try{
        const catalog={revision:0,activeDatabaseId:'source',entries:[
            {id:'source',label:'Synthetic source',revision:0,state:'active',managed:true,retentionHold:false},
            {id:'target',label:'Synthetic target',revision:0,state:'restored',managed:true,retentionHold:false},
        ]};
        await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${installationId}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        const start=await registry.startSwitch({intent:{fromId:'source',toId:'target',catalogRevision:0,toRevision:0,confirmation:'target'},authorizedOwner:true,reauthenticated:true,
            deploymentSupported:true,expectedWorkerCount:0,currentRecovery:{databaseId:'source',databaseRevision:0,checkedAtMs:Date.now(),downloadable:true,testedRestoration:true},
            targetVerification:{databaseId:'target',databaseRevision:0,checkedAtMs:Date.now(),isolated:true,schemaCompatible:true,backgroundSyncDisabled:true}});
        if(start.decision!=='ready')throw new Error('Fixture admission failed');
        const serviceId='srv-fixture',oldProviderId=serviceId+'-lqrn2',oldRuntimeId=serviceId+'-hibernate-c984497bd-lqrn2',
            newProviderId=serviceId+'-zlkxf',newRuntimeId=serviceId+'-hibernate-77db67ddf5-zlkxf',artifact='a'.repeat(40),deploymentId='dep-fixture',token=randomBytes(32).toString('hex'),operationId=start.operationId;
        expect((await executeSwitchStep({registry,operationId,revision:1,rollbackAuthorized:false,verifyBeforeOpen:async()=>null,perform:async claim=>({
            operationId,claimId:claim.claimId,revision:1,phase:'freeze',outcome:'frozen',observedDatabaseId:'source',deploymentId:null,
            originalWritesClosed:true,targetWritesClosed:true,workerCount:0,
        })})).status).toBe('advanced');
        expect((await executeSwitchStep({registry,operationId,revision:2,rollbackAuthorized:false,verifyBeforeOpen:async()=>null,perform:async claim=>{
            expect(await bootstrap.reserve({claimId:claim.claimId,operationId,targetId:'target',token,serviceId,artifact,priorInstances:[oldProviderId]})).toBe(true);
            expect(await bootstrap.bindDeployment(claim.claimId,operationId,deploymentId)).toBe(true);
            return {operationId,claimId:claim.claimId,revision:2,phase:'activate-target',outcome:'deployed',observedDatabaseId:'target',deploymentId,
                originalWritesClosed:true,targetWritesClosed:true,workerCount:0};
        }})).status).toBe('advanced');
        const env:NodeJS.ProcessEnv={NODE_ENV:'test',RENDER:'true',RENDER_SERVICE_ID:serviceId,RENDER_INSTANCE_ID:newRuntimeId,RENDER_GIT_COMMIT:artifact,
            DATABASE_URL:'postgresql://synthetic:fake@target.invalid/demo',MRNODE_RECOVERY_BOOTSTRAP_TOKEN:token};
        const request=createRenderBootstrapRequest(env,installationId)!;
        expect(request.operationId).toBeNull();
        const keys=generateKeyPairSync('ed25519');
        const observe=vi.fn(async()=>({deploymentId,serviceId,artifact,live:true,noCompetingDeployment:true,
            instances:[{id:newProviderId,createdAtMs:Date.now()+1,ready:true}],oldWritesClosed:true,targetWritesClosed:true,workerCount:0,instanceIdentityMode:'render-free-hibernate' as const}));
        const handler=createRuntimeBootstrapHandler({registry:bootstrap,operatorPrivateKey:keys.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            expectedDatabaseBinding:async(_id,nonce)=>runtimeBindingForNonce(nonce,env.DATABASE_URL!),observe});
        const client=createRuntimeBootstrapClient({operatorOrigin:'https://operator.fixture.invalid',operatorPublicKey:keys.publicKey,fetchImpl:(u,i)=>handler(new Request(u,i))});
        const signal=new AbortController().signal;
        expect(await client({...request,instanceId:oldRuntimeId},signal)).toBeNull();
        expect(await bootstrap.pending({...request,instanceId:oldRuntimeId})).toBeNull();
        const pending=await bootstrap.pending(request);expect(pending).not.toBeNull();
        expect(await bootstrap.consume({...request,instanceId:oldRuntimeId},pending!)).toBe(false);
        expect(await client({...request,token:'b'.repeat(64)},signal)).toBeNull();
        const good=await observe();
        observe.mockResolvedValueOnce({...good,instances:[...good.instances,{id:oldProviderId,createdAtMs:Date.now()-10000,ready:true}]});
        expect(await client(request,signal)).toBeNull();
        const results=await Promise.all([client(request,signal),client({...request,nonce:'c'.repeat(64),databaseBinding:runtimeBindingForNonce('c'.repeat(64),env.DATABASE_URL!)},signal)]);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(results.find(Boolean)).toMatchObject({deploymentId,databaseId:'target',instanceId:newRuntimeId,launchRevision:4});
        expect(await client(request,signal)).toBeNull();
        const [stored]=await admin.$queryRaw<Array<{token_digest:string;instance_id:string}>>`SELECT token_digest,instance_id FROM mrnode_control.runtime_bootstrap WHERE installation_id=${installationId}::uuid`;
        expect(stored.token_digest).not.toBe(token);expect(stored.instance_id).toBe(newRuntimeId);
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('source');
        // The fixture's provider is synthetic; precise authority/claim and
        // separate launch/traffic coordination are actually persisted in PG.
        const selectedIndex=results.findIndex(Boolean);
        const bootstrapRequest=selectedIndex===0?request:{...request,nonce:'c'.repeat(64),databaseBinding:runtimeBindingForNonce('c'.repeat(64),env.DATABASE_URL!)};
        const boot=results[selectedIndex]!;
        const scope={installationId,operationId:boot.operationId,revision:boot.launchRevision,deploymentId:boot.deploymentId,databaseId:boot.databaseId};
        const gate=createRecoveryLaunchGate({scope,runtimeEnv:env,operatorPublicKey:keys.publicKey.export({type:'spki',format:'pem'}).toString(),launch:async()=>true});
        const snapshot={accounts:[{subject:'owner',enabled:true,sessionVersion:1,credentialEpoch:1,administrator:true}],grants:[]};
        await admin.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
            VALUES(${installationId}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},${ALL_RECOVERY_COVERAGE},${JSON.stringify(snapshot)}::jsonb)`;
        await admin.$executeRaw`INSERT INTO mrnode_control.switch_preflight(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            source_recovery_checked_at,target_checked_at,source_archive_downloadable,source_archive_restored_separately,target_isolated,target_schema_compatible,target_background_disabled,access_epoch,target_snapshot)
            VALUES(${installationId}::uuid,0,'source',0,'target',0,clock_timestamp(),clock_timestamp(),true,true,true,true,true,1,${JSON.stringify(snapshot)}::jsonb)`;
        await admin.$executeRaw`INSERT INTO mrnode_control.switch_access_artifact(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            access_epoch,source_artifact_digest,target_artifact_digest,source_migration_digest,target_migration_digest,source_quiescent,target_quiescent,checked_at)
            VALUES(${installationId}::uuid,0,'source',0,'target',0,1,${'a'.repeat(64)},${'a'.repeat(64)},${'b'.repeat(64)},${'b'.repeat(64)},true,true,clock_timestamp())`;
        expect((await executeSwitchStep({registry,operationId,revision:3,rollbackAuthorized:false,verifyBeforeOpen:async()=>null,perform:async claim=>({
            operationId,claimId:claim.claimId,revision:3,phase:'verify-target',outcome:'verified',observedDatabaseId:'target',deploymentId,
            originalWritesClosed:true,targetWritesClosed:true,workerCount:0,
        })})).status).toBe('advanced');
        let roleOpen=false,privateReady=false,trafficAdmitted=false;
        const launchObserve=async()=>({deploymentId,databaseId:'target',exclusiveDirectBinding:true,accessVerified:true,
            oldRuntimeClosed:true,targetRuntimeClosed:!roleOpen,workerCount:0});
        const trafficObserve=async()=>({deploymentId,databaseId:'target',exclusiveDirectBinding:true,accessVerified:true,
            oldRuntimeClosed:true,targetRuntimeOpen:roleOpen,privateRuntimeReady:privateReady,workerCount:0});
        const openExact=vi.fn(async()=>{roleOpen=true;});
        const processNonce=randomBytes(32).toString('hex'),signingKey=randomBytes(32).toString('hex'),bearer=randomBytes(32).toString('hex');
        const config:ProofConfig={authorizationToken:bearer,signingKey,databaseUrl:env.DATABASE_URL!,database:'demo',cluster:'123456789',role:'synthetic',
            serviceId,instanceId:newRuntimeId,commit:artifact,databaseId:'target'};
        const physical={database:config.database,cluster:config.cluster,role:config.role},createdAtMs=Date.now()-100;
        const observerConfig={origin:'https://fixture.invalid',authorizationToken:bearer,signingKey,
            observeProvider:async()=>({serviceId,deploymentId,commit:artifact,live:true,noCompetingDeployment:true,checkedAtMs:Date.now(),
                instances:[{id:newProviderId,ready:true,createdAtMs}],instanceIdentityMode:'render-free-hibernate' as const}),
            fetchImpl:async (url:Parameters<typeof fetch>[0])=>Response.json(makeRuntimeProof({config,nonce:new URL(String(url)).searchParams.get('nonce')!,processNonce,now:Date.now(),
                observed:{...physical,ordinary:true,ssl:true,readOnly:true},databaseBinding:runtimeBindingForNonce(new URL(String(url)).searchParams.get('nonce')!,env.DATABASE_URL!)}))};
        const coordinator=createRuntimeOpenCoordinator({bootstrap,registry,operatorPrivateKey:keys.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            expectedRuntimeUrl:async()=>env.DATABASE_URL!,observeBeforeLaunch:launchObserve,openExactRuntimeRole:openExact,
            observePrivateReady:trafficObserve,observeTrafficAdmitted:async()=>trafficAdmitted?{...await trafficObserve(),trafficAdmitted:true}:null,
            expectedPhysicalIdentity:async()=>physical,observePrivateProof:createRuntimePrivateReadyObserver(observerConfig),observeRuntimeProof:createRuntimeProofObserver(observerConfig)});
        const waiting={bootstrap:bootstrapRequest,challenge:gate.challenge};
        // Matching API suffix is never a substitute for the literal bound process.
        expect(await bootstrap.readBound({...bootstrapRequest,instanceId:serviceId+'-hibernate-aaaaaaaaa-zlkxf'})).toBeNull();
        const openHandler=createRuntimeOpenHandler(coordinator);
        const openClient=createRuntimeOpenClient({operatorOrigin:'https://operator.fixture.invalid',fetchImpl:(u,i)=>openHandler(new Request(u,i))});
        expect(await openClient.launch({...waiting,challenge:{...gate.challenge,databaseBinding:'f'.repeat(64)}},signal)).toBeNull();
        expect((await registry.inspectSwitchStep())?.claimed).toBe(false);
        expect(await openClient.ready(waiting,signal)).toBe(true);
        const permit=await openClient.launch(waiting,signal);
        expect(permit).not.toBeNull();expect(openExact).toHaveBeenCalledOnce();
        expect(await openClient.ready(waiting,signal)).toBe(false);
        expect(await openClient.launch(waiting,signal)).toBeNull();
        expect(await openClient.traffic(waiting,signal)).toBeNull();
        expect(await gate.release(permit!)).toBe(true);privateReady=true;
        expect(await openClient.confirm(waiting,signal)).toBe(false);
        const traffic=await openClient.traffic(waiting,signal);expect(traffic).not.toBeNull();
        expect(await openClient.traffic(waiting,signal)).toBeNull();
        trafficAdmitted=true;
        expect(await openClient.confirm(waiting,signal)).toBe(true);
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('target');
        expect((await registry.read())?.catalog.entries.find(e=>e.id==='source')).toMatchObject({state:'retired',retentionHold:true});
        const restart=createRenderBootstrapRequest({...env,RENDER_INSTANCE_ID:serviceId+'-hibernate-77db67ddf5-abcde'},installationId)!;
        expect(await client(restart,signal)).toBeNull();
    }finally{await Promise.allSettled([admin.$disconnect(),op.$disconnect()]);}
},15000);
