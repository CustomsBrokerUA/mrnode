// @vitest-environment node
import {randomUUID,generateKeyPairSync,randomBytes} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {executeSwitchStep} from './switch-operator';
import {PostgresRuntimeBootstrap,createRenderBootstrapRequest} from './runtime-bootstrap';
import {createRuntimeBootstrapHandler,createRuntimeBootstrapClient} from './runtime-bootstrap-transport';
import {runtimeBindingForNonce} from './runtime-launch-gate';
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
        const serviceId='srv-fixture',artifact='a'.repeat(40),deploymentId='dep-fixture',token=randomBytes(32).toString('hex'),operationId=start.operationId;
        expect((await executeSwitchStep({registry,operationId,revision:1,rollbackAuthorized:false,verifyBeforeOpen:async()=>null,perform:async claim=>({
            operationId,claimId:claim.claimId,revision:1,phase:'freeze',outcome:'frozen',observedDatabaseId:'source',deploymentId:null,
            originalWritesClosed:true,targetWritesClosed:true,workerCount:0,
        })})).status).toBe('advanced');
        expect((await executeSwitchStep({registry,operationId,revision:2,rollbackAuthorized:false,verifyBeforeOpen:async()=>null,perform:async claim=>{
            expect(await bootstrap.reserve({claimId:claim.claimId,operationId,targetId:'target',token,serviceId,artifact,priorInstances:['old-instance']})).toBe(true);
            expect(await bootstrap.bindDeployment(claim.claimId,operationId,deploymentId)).toBe(true);
            return {operationId,claimId:claim.claimId,revision:2,phase:'activate-target',outcome:'deployed',observedDatabaseId:'target',deploymentId,
                originalWritesClosed:true,targetWritesClosed:true,workerCount:0};
        }})).status).toBe('advanced');
        const env:NodeJS.ProcessEnv={NODE_ENV:'test',RENDER:'true',RENDER_SERVICE_ID:serviceId,RENDER_INSTANCE_ID:'new-instance',RENDER_GIT_COMMIT:artifact,
            DATABASE_URL:'postgresql://synthetic:fake@target.invalid/demo',MRNODE_RECOVERY_BOOTSTRAP_TOKEN:token};
        const request=createRenderBootstrapRequest(env,installationId)!;
        expect(request.operationId).toBeNull();
        const keys=generateKeyPairSync('ed25519');
        const observe=vi.fn(async()=>({deploymentId,serviceId,artifact,live:true,noCompetingDeployment:true,
            instances:[{id:'new-instance',createdAtMs:Date.now()+1,ready:true}],oldWritesClosed:true,targetWritesClosed:true,workerCount:0}));
        const handler=createRuntimeBootstrapHandler({registry:bootstrap,operatorPrivateKey:keys.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            expectedDatabaseBinding:async(_id,nonce)=>runtimeBindingForNonce(nonce,env.DATABASE_URL!),observe});
        const client=createRuntimeBootstrapClient({operatorOrigin:'https://operator.fixture.invalid',operatorPublicKey:keys.publicKey,fetchImpl:(u,i)=>handler(new Request(u,i))});
        const signal=new AbortController().signal;
        expect(await client({...request,instanceId:'old-instance'},signal)).toBeNull();
        expect(await client({...request,token:'b'.repeat(64)},signal)).toBeNull();
        const good=await observe();
        observe.mockResolvedValueOnce({...good,instances:[...good.instances,{id:'old-instance',createdAtMs:Date.now()-10000,ready:true}]});
        expect(await client(request,signal)).toBeNull();
        const results=await Promise.all([client(request,signal),client({...request,nonce:'c'.repeat(64),databaseBinding:runtimeBindingForNonce('c'.repeat(64),env.DATABASE_URL!)},signal)]);
        expect(results.filter(Boolean)).toHaveLength(1);
        expect(results.find(Boolean)).toMatchObject({deploymentId,databaseId:'target',instanceId:'new-instance',launchRevision:4});
        expect(await client(request,signal)).toBeNull();
        const [stored]=await admin.$queryRaw<Array<{token_digest:string;instance_id:string}>>`SELECT token_digest,instance_id FROM mrnode_control.runtime_bootstrap WHERE installation_id=${installationId}::uuid`;
        expect(stored.token_digest).not.toBe(token);expect(stored.instance_id).toBe('new-instance');
        expect((await registry.read())?.catalog.activeDatabaseId).toBe('source');
    }finally{await Promise.allSettled([admin.$disconnect(),op.$disconnect()]);}
},15000);
