// @vitest-environment node
import {randomUUID,generateKeyPairSync,randomBytes} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {executeSwitchStep} from './switch-operator';
import {PostgresRuntimeBootstrap,createRenderBootstrapRequest,issueRuntimeBootstrap} from './runtime-bootstrap';
import {createRuntimeOpenCoordinator} from './runtime-open-coordinator';
import {createRuntimePrivateReadyObserver,createRuntimeProofObserver} from './runtime-proof-observer';
import {makeRuntimeProof,type ProofConfig} from './runtime-proof-shared';
import {createRecoveryLaunchGate,runtimeBindingForNonce} from './runtime-launch-gate';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const client=(role:string)=>new PrismaClient({datasources:{db:{url:'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control?sslmode=disable&connection_limit=1&connect_timeout=2'}}});
it.runIf(enabled)('requires exact durable ordinary rollback approval, fresh post-freeze access and a new bound runtime before reopening the old DB',async()=>{
    const admin=client('qaprovision'),operator=client('qa_switch'),approver=client('qa_rollback_approver');
    try{
        const installationId=randomUUID(),registry=new PostgresControlRegistry(operator,installationId),bootstrap=new PostgresRuntimeBootstrap(operator,installationId);
        const catalog={revision:0,activeDatabaseId:'source',entries:[
            {id:'source',label:'Synthetic source',revision:0,state:'active',managed:true,retentionHold:false},
            {id:'target',label:'Synthetic target',revision:0,state:'restored',managed:true,retentionHold:false},
        ]};
        const snapshot={accounts:[{subject:'owner',enabled:true,sessionVersion:1,credentialEpoch:1,administrator:true}],grants:[]};
        await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${installationId}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        await admin.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
            VALUES(${installationId}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},${ALL_RECOVERY_COVERAGE},${JSON.stringify(snapshot)}::jsonb)`;
        await admin.$executeRaw`INSERT INTO mrnode_control.switch_preflight(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            source_recovery_checked_at,target_checked_at,source_archive_downloadable,source_archive_restored_separately,target_isolated,target_schema_compatible,target_background_disabled,access_epoch,target_snapshot)
            VALUES(${installationId}::uuid,0,'source',0,'target',0,clock_timestamp(),clock_timestamp(),true,true,true,true,true,1,${JSON.stringify(snapshot)}::jsonb)`;
        await admin.$executeRaw`INSERT INTO mrnode_control.switch_access_artifact(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            access_epoch,source_artifact_digest,target_artifact_digest,source_migration_digest,target_migration_digest,source_quiescent,target_quiescent,checked_at)
            VALUES(${installationId}::uuid,0,'source',0,'target',0,1,${'a'.repeat(64)},${'a'.repeat(64)},${'b'.repeat(64)},${'b'.repeat(64)},true,true,clock_timestamp())`;
        const intent={fromId:'source',toId:'target',toRevision:0,catalogRevision:0,confirmation:'target'};
        const start=await registry.startSwitchWithAuthority({intent,authorizedOwner:true,reauthenticated:true,deploymentSupported:true,expectedWorkerCount:0});
        if(start.decision!=='ready')throw new Error('Fixture not admitted');
        const operationId=start.operationId;
        const step=async(revision:number,rollbackAuthorized:boolean,perform:Parameters<typeof executeSwitchStep>[0]['perform'])=>
            executeSwitchStep({registry,operationId,revision,rollbackAuthorized,perform,verifyBeforeOpen:async()=>null});
        expect((await step(1,false,async c=>({operationId,claimId:c.claimId,revision:1,phase:'freeze',outcome:'frozen',observedDatabaseId:'source',
            deploymentId:null,originalWritesClosed:true,targetWritesClosed:true,workerCount:0}))).status).toBe('advanced');
        expect((await step(2,false,async c=>({operationId,claimId:c.claimId,revision:2,phase:'activate-target',outcome:'deployed',observedDatabaseId:'target',
            deploymentId:'dep-failed',originalWritesClosed:true,targetWritesClosed:true,workerCount:0}))).status).toBe('advanced');
        expect((await step(3,false,async c=>({operationId,claimId:c.claimId,revision:3,phase:'verify-target',outcome:'definitive-failure',observedDatabaseId:'target',
            deploymentId:'dep-failed',originalWritesClosed:true,targetWritesClosed:true,workerCount:0}))).status).toBe('advanced');
        expect((await registry.read())?.operation?.state.phase).toBe('rollback');
        expect(await registry.claimSwitchStep(operationId,4)).toBeNull(); // even direct claim cannot bypass approval
        const approval={operationId,revision:4,catalogRevision:0,originalId:'source',targetId:'target',confirmation:'source',actorId:'owner',
            authorizedOwner:true,reauthenticated:true,sourceFenced:true,targetFenced:true,workerCount:0,fencesCheckedAtMs:Date.now()};
        const authorizer=new PostgresControlRegistry(approver,installationId);
        expect(await authorizer.approveOrdinaryRollback({...approval,confirmation:'target'})).toBe(false);
        expect(await authorizer.approveOrdinaryRollback({...approval,sourceFenced:false})).toBe(false);
        await new Promise(resolve=>setTimeout(resolve,5));
        expect(await authorizer.approveOrdinaryRollback({...approval,fencesCheckedAtMs:Date.now()})).toBe(true);
        expect(await authorizer.approveOrdinaryRollback({...approval,fencesCheckedAtMs:Date.now()})).toBe(false);
        await expect(operator.$executeRaw`UPDATE mrnode_control.ordinary_rollback_approval SET expires_at=clock_timestamp()+interval '30 minutes' WHERE operation_id=${operationId}::uuid`).rejects.toThrow();
        const serviceId='srv-fixture',artifact='a'.repeat(40),deploymentId='dep-rollback',token=randomBytes(32).toString('hex');
        const oldId=serviceId+'-lqrn2',newId=serviceId+'-zlkxf';
        expect((await step(4,true,async c=>{
            expect(await bootstrap.reserve({claimId:c.claimId,operationId,targetId:'target',token,serviceId,artifact,priorInstances:[oldId]})).toBe(false);
            expect(await bootstrap.reserve({claimId:c.claimId,operationId,targetId:'source',token,serviceId,artifact,priorInstances:[oldId]})).toBe(true);
            expect(await bootstrap.bindDeployment(c.claimId,operationId,deploymentId)).toBe(true);
            return {operationId,claimId:c.claimId,revision:4,phase:'rollback',outcome:'deployed',observedDatabaseId:'source',deploymentId,
                originalWritesClosed:true,targetWritesClosed:true,workerCount:0};
        })).status).toBe('advanced');
        const env:NodeJS.ProcessEnv={NODE_ENV:'test',RENDER:'true',RENDER_SERVICE_ID:serviceId,RENDER_INSTANCE_ID:newId,
            RENDER_GIT_COMMIT:artifact,DATABASE_URL:'postgresql://synthetic:fixture@source.invalid/demo',MRNODE_RECOVERY_BOOTSTRAP_TOKEN:token};
        const request=createRenderBootstrapRequest(env,installationId)!;
        const key=generateKeyPairSync('ed25519'),privateKey=key.privateKey.export({type:'pkcs8',format:'pem'}).toString();
        const boot=await issueRuntimeBootstrap({registry:bootstrap,request,operatorPrivateKey:privateKey,
            expectedDatabaseBinding:async(id,nonce)=>id==='source'?runtimeBindingForNonce(nonce,env.DATABASE_URL!):null,
            observe:async()=>({deploymentId,serviceId,artifact,live:true,noCompetingDeployment:true,
                instances:[{id:newId,createdAtMs:Date.now()+1,ready:true}],oldWritesClosed:true,targetWritesClosed:true,workerCount:0})});
        expect(boot).toMatchObject({databaseId:'source',launchRevision:6});
        expect((await step(5,true,async c=>({operationId,claimId:c.claimId,revision:5,phase:'verify-original',outcome:'verified',observedDatabaseId:'source',
            deploymentId,originalWritesClosed:true,targetWritesClosed:true,workerCount:0}))).status).toBe('advanced');
        const gate=createRecoveryLaunchGate({scope:{installationId,operationId,revision:boot!.launchRevision,deploymentId,databaseId:'source'},
            runtimeEnv:env,operatorPublicKey:key.publicKey.export({type:'spki',format:'pem'}).toString(),launch:async()=>true});
        const waiting={bootstrap:request,challenge:gate.challenge};
        let roleOpen=false,privateReady=false,trafficAdmitted=false;
        const gateObserve=async()=>({deploymentId,databaseId:'source',exclusiveDirectBinding:true,accessVerified:true,oldRuntimeClosed:true,
            targetRuntimeClosed:!roleOpen,workerCount:0});
        const trafficObserve=async()=>({deploymentId,databaseId:'source',exclusiveDirectBinding:true,accessVerified:true,oldRuntimeClosed:true,
            targetRuntimeOpen:roleOpen,privateRuntimeReady:privateReady,workerCount:0});
        const openRole=vi.fn(async()=>{roleOpen=true;});
        const processNonce=randomBytes(32).toString('hex'),signingKey=randomBytes(32).toString('hex'),bearer=randomBytes(32).toString('hex');
        const config:ProofConfig={authorizationToken:bearer,signingKey,databaseUrl:env.DATABASE_URL!,database:'demo',cluster:'123456789',role:'synthetic',
            serviceId,instanceId:newId,commit:artifact,databaseId:'source'};
        const physical={database:config.database,cluster:config.cluster,role:config.role};
        const observerConfig={origin:'https://fixture.invalid',authorizationToken:bearer,signingKey,
            observeProvider:async()=>({serviceId,deploymentId,commit:artifact,live:true,noCompetingDeployment:true,checkedAtMs:Date.now(),
                instances:[{id:newId,ready:true,createdAtMs:0}]}),
            fetchImpl:async (url:Parameters<typeof fetch>[0])=>Response.json(makeRuntimeProof({config,nonce:new URL(String(url)).searchParams.get('nonce')!,processNonce,now:Date.now(),
                observed:{...physical,ordinary:true,ssl:true,readOnly:true},
                databaseBinding:runtimeBindingForNonce(new URL(String(url)).searchParams.get('nonce')!,env.DATABASE_URL!)}))};
        const coordinator=createRuntimeOpenCoordinator({bootstrap,registry,operatorPrivateKey:privateKey,expectedRuntimeUrl:async()=>env.DATABASE_URL!,
            observeBeforeLaunch:gateObserve,openExactRuntimeRole:openRole,observePrivateReady:trafficObserve,
            observeTrafficAdmitted:async()=>trafficAdmitted?{...await trafficObserve(),trafficAdmitted:true}:null,
            expectedPhysicalIdentity:async()=>physical,observePrivateProof:createRuntimePrivateReadyObserver(observerConfig),observeRuntimeProof:createRuntimeProofObserver(observerConfig)});
        expect(await coordinator.ready(waiting)).toBe(false); // pre-freeze evidence cannot be reused
        await admin.$executeRaw`UPDATE mrnode_control.switch_access_artifact SET checked_at=clock_timestamp() WHERE installation_id=${installationId}::uuid`;
        expect(await coordinator.ready(waiting)).toBe(true);
        await admin.$executeRaw`UPDATE mrnode_control.recovery_authority SET access_epoch=2 WHERE installation_id=${installationId}::uuid`;
        expect(await coordinator.ready(waiting)).toBe(false);
        expect(await coordinator.launch(waiting)).toBeNull();expect(openRole).not.toHaveBeenCalled();
        // Synthetic fixture reverses its artificial epoch edit only to exercise
        // the positive route. A real changed authority must be independently reverified.
        await admin.$executeRaw`UPDATE mrnode_control.recovery_authority SET access_epoch=1 WHERE installation_id=${installationId}::uuid`;
        expect(await coordinator.launch({...waiting,challenge:{...gate.challenge,databaseId:'target'}})).toBeNull();
        const permit=await coordinator.launch(waiting);expect(permit).not.toBeNull();expect(openRole).toHaveBeenCalledOnce();
        expect(await coordinator.launch(waiting)).toBeNull();
        expect(await coordinator.traffic(waiting)).toBeNull();expect(await gate.release(permit!)).toBe(true);privateReady=true;
        expect(await coordinator.confirm(waiting)).toBe(false);
        const traffic=await coordinator.traffic(waiting);expect(traffic).not.toBeNull();expect(await coordinator.traffic(waiting)).toBeNull();
        trafficAdmitted=true;
        expect(await coordinator.confirm(waiting)).toBe(true);
        const final=await registry.read();
        expect(final).toMatchObject({revision:7,operation:null,catalog:{revision:7,activeDatabaseId:'source'}});
        expect(final?.catalog.entries.find(e=>e.id==='source')).toMatchObject({revision:7,state:'active'});
        expect(final?.catalog.entries.find(e=>e.id==='target')).toMatchObject({revision:0,state:'restored'});
        expect(await coordinator.confirm(waiting)).toBe(false);
    }finally{await Promise.allSettled([admin,operator,approver].map(c=>c.$disconnect()));}
},20000);
