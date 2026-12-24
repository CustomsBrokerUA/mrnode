import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { PostgresControlRegistry } from './control-registry';
import { executeSwitchStep, type SwitchStepReceipt } from './switch-operator';
import { createRecoveryLaunchGate } from './runtime-launch-gate';
import { issueRuntimeLaunchPermit } from './runtime-release-authority';
import {issueRuntimeTrafficPermit} from './runtime-traffic-authority';
import { createPostgresRuntimeFence,createPostgresRuntimeOpening } from './postgres-runtime-fence';

const enabled = process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE === '1';
type Claim = Parameters<Parameters<typeof executeSwitchStep>[0]['perform']>[0];
function client(role: string) {
    return new PrismaClient({datasources:{db:{
        url:'postgresql://' + role + ':fixture-local-only@127.0.0.1:38531/qa_control?sslmode=disable&connection_limit=1&connect_timeout=2',
    }}});
}
const receipt = (claim: Claim, change: Partial<SwitchStepReceipt> = {}): SwitchStepReceipt => ({
    operationId:claim.operationId, claimId:claim.claimId, revision:claim.state.revision, phase:claim.state.phase,
    outcome:'verified', observedDatabaseId: ['freeze','rollback','verify-original','open-original'].includes(claim.state.phase)
        ? claim.state.originalId : claim.state.targetId,
    originalWritesClosed:true,targetWritesClosed:true,workerCount:0,
    deploymentId:claim.previousDeploymentId,...change,
});
it.runIf(enabled)('claims exact switch steps durably and stops on stale or unknown provider receipts', async () => {
    const admin = client('qaprovision'), one = client('qa_switch'), two = client('qa_switch');
    try {
        async function fixture(expectedWorkerCount:0|1=1) {
            const id = randomUUID();
            const catalog = {revision:0,activeDatabaseId:'old',entries:[
                {id:'old',label:'Fictional old',revision:0,state:'active',managed:true,retentionHold:false},
                {id:'new',label:'Fictional new',revision:0,state:'restored',managed:true,retentionHold:false},
            ]};
            await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${id}::uuid,${JSON.stringify(catalog)}::jsonb)`;
            const a = new PostgresControlRegistry(one,id), b = new PostgresControlRegistry(two,id);
            const start = await a.startSwitch({
                intent:{fromId:'old',toId:'new',toRevision:0,catalogRevision:0,confirmation:'new'},
                authorizedOwner:true,reauthenticated:true,deploymentSupported:true,expectedWorkerCount,
                currentRecovery:{databaseId:'old',databaseRevision:0,checkedAtMs:Date.now(),downloadable:true,testedRestoration:true},
                targetVerification:{databaseId:'new',databaseRevision:0,checkedAtMs:Date.now(),isolated:true,schemaCompatible:true,backgroundSyncDisabled:true},
            });
            if(start.decision!=='ready') throw new Error('Fixture operation not ready');
            const perform = vi.fn(async (claim:Claim) => {
                const phase=claim.state.phase;
                switch(phase) {
                    case 'freeze':return receipt(claim,{outcome:'frozen',deploymentId:null});
                    case 'activate-target':return receipt(claim,{outcome:'deployed',deploymentId:'fixture-deploy-new'});
                    case 'rollback':return receipt(claim,{outcome:'deployed',deploymentId:'fixture-deploy-old'});
                    case 'open-target':return receipt(claim,{outcome:'opened',targetWritesClosed:false,workerCount:1});
                    case 'open-original':return receipt(claim,{outcome:'opened',originalWritesClosed:false,workerCount:1});
                    default:return receipt(claim);
                }
            });
            const verifyBeforeOpen=vi.fn(async(claim:Claim)=>receipt(claim));
            const step=(revision:number, overrides:Partial<Parameters<typeof executeSwitchStep>[0]>={}) =>
                executeSwitchStep({registry:a,operationId:start.operationId,revision,rollbackAuthorized:false,perform,verifyBeforeOpen,...overrides});
            const claims=()=>admin.$queryRaw<Array<{revision:number;done:boolean;deployment_id:string|null}>>`
                SELECT revision,completed_at IS NOT NULL AS done,deployment_id FROM mrnode_control.switch_step_claim
                WHERE installation_id=${id}::uuid ORDER BY revision`;
            return {id,a,b,start,perform,verifyBeforeOpen,step,claims};
        }
        const f=await fixture();
        // Race independent DB clients. Provider callback runs exactly once.
        const race=await Promise.all([f.step(1),f.step(1,{registry:f.b})]);
        expect(race.map(r=>r.status).sort()).toEqual(['advanced','not-claimed']);
        expect(f.perform).toHaveBeenCalledTimes(1);
        expect(await f.a.recordObservation(f.start.operationId,{revision:2,type:'deployment-started'})).toBeNull();
        expect((await f.step(2)).status).toBe('advanced');
        expect((await f.step(3)).status).toBe('advanced');
        expect((await f.a.read())?.catalog.activeDatabaseId).toBe('old');
        expect((await f.step(4)).status).toBe('advanced');
        expect(f.verifyBeforeOpen).toHaveBeenCalledOnce();
        expect((await f.a.read())?.catalog.activeDatabaseId).toBe('new');
        expect(await f.claims()).toEqual([
            {revision:1,done:true,deployment_id:null},
            {revision:2,done:true,deployment_id:'fixture-deploy-new'},
            {revision:3,done:true,deployment_id:'fixture-deploy-new'},
            {revision:4,done:true,deployment_id:'fixture-deploy-new'},
        ]);

        const stale=await fixture();
        await stale.step(1); await stale.step(2);
        expect(await stale.step(3,{perform:async c=>receipt(c,{deploymentId:'old-provider-deploy'})})).toEqual({status:'reconcile'});
        expect(await stale.step(3)).toEqual({status:'not-claimed'});
        expect((await stale.claims()).at(-1)?.done).toBe(false);
        expect((await stale.a.read())?.operation?.state.phase).toBe('verify-target');

        const unknown=await fixture();
        expect(await unknown.step(1,{perform:async()=>{throw new Error('Lost provider response');}})).toEqual({status:'reconcile'});
        expect(await unknown.step(1,{registry:unknown.b})).toEqual({status:'not-claimed'});
        expect((await unknown.a.read())?.operation?.state.phase).toBe('freeze');

        const failed=await fixture();
        await failed.step(1); await failed.step(2);
        expect(await failed.step(3,{perform:async c=>receipt(c,{outcome:'definitive-failure'})})).toMatchObject({status:'advanced',state:{phase:'rollback'}});
        expect(await failed.step(4)).toEqual({status:'rollback-approval-required'});
        expect(await failed.step(4,{rollbackAuthorized:true})).toEqual({status:'not-claimed'});
        const approver=client('qa_rollback_approver');
        try{
            const exactApproval={operationId:failed.start.operationId,revision:4,catalogRevision:0,originalId:'old',targetId:'new',confirmation:'old',
                actorId:'fixture-owner',authorizedOwner:true,reauthenticated:true,sourceFenced:true,targetFenced:true,workerCount:0,
                fencesCheckedAtMs:Date.now()};
            expect(await failed.a.approveOrdinaryRollback(exactApproval)).toBe(false); // worker cannot approve itself
            await new Promise(resolve=>setTimeout(resolve,10));
            expect(await new PostgresControlRegistry(approver,failed.id).approveOrdinaryRollback({...exactApproval,fencesCheckedAtMs:Date.now()})).toBe(true);
        }finally{await approver.$disconnect();}
        expect(await failed.step(4,{rollbackAuthorized:true})).toMatchObject({status:'advanced',state:{phase:'verify-original'}});
        await failed.step(5,{rollbackAuthorized:true});
        expect(await failed.step(6,{rollbackAuthorized:true})).toMatchObject({status:'advanced',state:{phase:'rolled-back'}});
        expect((await failed.a.read())?.catalog.activeDatabaseId).toBe('old');
        const returned=await failed.a.read();expect(returned?.catalog.revision).toBe(returned?.revision);

        const lostFence=await fixture();
        await lostFence.step(1); await lostFence.step(2); await lostFence.step(3);
        const neverOpen=vi.fn(async(c:Claim)=>receipt(c,{outcome:'opened'}));
        expect(await lostFence.step(4,{perform:neverOpen,verifyBeforeOpen:async c=>receipt(c,{originalWritesClosed:false})})).toEqual({status:'reconcile'});
        expect(neverOpen).not.toHaveBeenCalled();
        expect(await lostFence.step(4)).toEqual({status:'not-claimed'});

        const launchFixture=await fixture(0);
        await launchFixture.step(1); await launchFixture.step(2); await launchFixture.step(3);
        // Two actual disposable physical PostgreSQL instances, in addition
        // to the independent registry above. No shared runtime connection.
        const url=(role:string,port:number)=>`postgresql://${role}:fixture-local-only@127.0.0.1:${port}/qa_physical?sslmode=disable&connection_limit=1&connect_timeout=2`;
        const conn=(role:string,port:number)=>new PrismaClient({datasources:{db:{url:url(role,port)}}});
        const cp=[38532,38533].map(port=>conn('qaprovision',port));
        const ops=[38532,38533].map(port=>conn('qa_launch_operator',port));
        const staleSource=conn('qa_launch_runtime',38532), earlyTarget=conn('qa_launch_runtime',38533);
        try {
            for(let i=0;i<2;i++){
                await cp[i].$executeRaw`CREATE ROLE qa_launch_operator LOGIN CREATEROLE PASSWORD 'fixture-local-only'`;
                await ops[i].$executeRaw`CREATE ROLE qa_launch_runtime NOLOGIN PASSWORD 'fixture-local-only'`;
                await ops[i].$executeRaw`GRANT qa_launch_runtime TO qa_launch_operator WITH INHERIT TRUE, SET TRUE`;
                await cp[i].$executeRaw`CREATE TABLE launch_probe (n integer)`;
                await cp[i].$executeRaw`GRANT SELECT, INSERT ON launch_probe TO qa_launch_runtime`;
            }
            await ops[0].$executeRaw`ALTER ROLE qa_launch_runtime LOGIN`;
            await staleSource.$queryRaw`SELECT 1`;
            const sourceFence=createPostgresRuntimeFence({control:ops[0],databaseId:'old',runtimeRole:'qa_launch_runtime',operatorRole:'qa_launch_operator',attest:async id=>id==='old'});
            const targetFence=createPostgresRuntimeFence({control:ops[1],databaseId:'new',runtimeRole:'qa_launch_runtime',operatorRole:'qa_launch_operator',attest:async id=>id==='new'});
            await sourceFence.close();
            expect(await sourceFence.isClosed()).toBe(true);
            expect(await targetFence.isClosed()).toBe(true);
            await expect(staleSource.$executeRaw`INSERT INTO launch_probe VALUES (99)`).rejects.toThrow();
            await expect(earlyTarget.$queryRaw`SELECT 1`).rejects.toThrow();
            const reservations=async()=>admin.$queryRaw<Array<{count:number}>>`
                SELECT count(*)::int AS count FROM mrnode_control.runtime_launch_claim lc
                JOIN mrnode_control.switch_step_claim sc USING(claim_id)
                WHERE sc.installation_id=${launchFixture.id}::uuid`;
            const opening=createPostgresRuntimeOpening({
                control:ops[1],databaseId:'new',runtimeRole:'qa_launch_runtime',operatorRole:'qa_launch_operator',attest:async id=>id==='new',
                authorizeOpening:async()=>await sourceFence.isClosed() && (await reservations())[0]?.count===1,
            });
            const {publicKey,privateKey}=generateKeyPairSync('ed25519');
            const runtimeEnv:NodeJS.ProcessEnv={NODE_ENV:'test',DATABASE_URL:url('qa_launch_runtime',38533)};
            const launch=vi.fn(async (env:Readonly<NodeJS.ProcessEnv>)=>{
                const runtime=new PrismaClient({datasources:{db:{url:env.DATABASE_URL}}});
                try{
                    expect(env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS).toBe('1');
                    await runtime.$executeRaw`INSERT INTO launch_probe VALUES (7)`;
                    return true;
                }finally{await runtime.$disconnect();}
            });
            const scope={installationId:launchFixture.id,operationId:launchFixture.start.operationId,
                revision:4,deploymentId:'fixture-deploy-new',databaseId:'new'};
            const gate=createRecoveryLaunchGate({scope,runtimeEnv,operatorPublicKey:publicKey.export({type:'spki',format:'pem'}).toString(),launch});
            const second=createRecoveryLaunchGate({scope,runtimeEnv,operatorPublicKey:publicKey.export({type:'spki',format:'pem'}).toString(),launch});
            const open=vi.fn(()=>opening.openOnce());
            let provenInside=false;
            expect(await launchFixture.step(4,{perform:async claim=>{
                const config={
                    claim,installationId:launchFixture.id,challenge:gate.challenge,
                    expectedRuntimeUrl:runtimeEnv.DATABASE_URL!,
                    operatorPrivateKey:privateKey.export({type:'pkcs8',format:'pem'}).toString(),
                    observe:async()=>{
                        const closed=await targetFence.isClosed();
                        if(!closed && !await opening.isOpenBeforeLaunch())return null;
                        return {deploymentId:'fixture-deploy-new',databaseId:'new',
                            exclusiveDirectBinding:true as const,accessVerified:true,oldRuntimeClosed:await sourceFence.isClosed(),targetRuntimeClosed:closed,workerCount:0};
                    },
                    openExactRuntimeRole:open,
                };
                expect(await issueRuntimeLaunchPermit({...config,registry:launchFixture.a,expectedRuntimeUrl:'postgresql://fake@wrong.invalid/demo'})).toBeNull();
                expect(await issueRuntimeLaunchPermit({...config,registry:launchFixture.a,challenge:{...gate.challenge,deploymentId:'wrong'}})).toBeNull();
                expect(open).not.toHaveBeenCalled();
                const results=await Promise.all([
                    issueRuntimeLaunchPermit({...config,registry:launchFixture.a}),
                    issueRuntimeLaunchPermit({...config,registry:launchFixture.b,challenge:second.challenge}),
                ]);
                expect(results.filter(Boolean)).toHaveLength(1);
                expect(open).toHaveBeenCalledTimes(1);
                expect(launch).not.toHaveBeenCalled();
                const index=results.findIndex(Boolean);
                expect(await (index===0?gate:second).release(results[index]!)).toBe(true);
                expect((index===0?second:gate).release(results[index]!)).toBeNull();
                expect(launch).toHaveBeenCalledTimes(1);
                expect(await sourceFence.isClosed()).toBe(true);
                expect(await cp[0].$queryRaw`SELECT * FROM launch_probe`).toEqual([]);
                expect(await cp[1].$queryRaw`SELECT * FROM launch_probe`).toEqual([{n:7}]);
                // Positive fixture-only readiness after the independently
                // opened target writes. Reserve exactly one traffic permit
                // across two control clients; never repeat on lost response.
                const selected=index===0?gate:second;
                const trafficConfig={claim,installationId:launchFixture.id,challenge:selected.challenge,
                    expectedRuntimeUrl:runtimeEnv.DATABASE_URL!,
                    operatorPrivateKey:privateKey.export({type:'pkcs8',format:'pem'}).toString(),
                    observe:async()=>({deploymentId:'fixture-deploy-new',databaseId:'new',exclusiveDirectBinding:true,
                        accessVerified:true,oldRuntimeClosed:await sourceFence.isClosed(),targetRuntimeOpen:await opening.isOpenBeforeLaunch(),
                        privateRuntimeReady:true,workerCount:0})};
                const grants=await Promise.all([
                    issueRuntimeTrafficPermit({...trafficConfig,registry:launchFixture.a}),
                    issueRuntimeTrafficPermit({...trafficConfig,registry:launchFixture.b}),
                ]);
                expect(grants.filter(Boolean)).toHaveLength(1);
                await expect(opening.openOnce()).rejects.toThrow();
                provenInside=true;
                // No completion receipt: worker/public opening isn't
                // implemented; uncertain operation stays durably claimed.
                return null;
            }})).toEqual({status:'reconcile'});
            expect(provenInside).toBe(true); // operator catches callback errors, so assert completion independently
            expect(open).toHaveBeenCalledTimes(1);
            expect(launch).toHaveBeenCalledTimes(1);
            expect(await cp[0].$queryRaw`SELECT * FROM launch_probe`).toEqual([]);
            expect(await cp[1].$queryRaw`SELECT * FROM launch_probe`).toEqual([{n:7}]);
            expect(await launchFixture.step(4)).toEqual({status:'not-claimed'});
            expect((await reservations())[0]?.count).toBe(1);
            expect((await launchFixture.a.read())?.catalog.activeDatabaseId).toBe('old');
        }finally{await Promise.allSettled([...cp,...ops,staleSource,earlyTarget].map(c=>c.$disconnect()));}

        const afterWrite=await fixture();
        await afterWrite.step(1); await afterWrite.step(2); await afterWrite.step(3);
        expect(await afterWrite.step(4,{perform:async c=>receipt(c,{outcome:'definitive-failure',targetWritesClosed:false})})).toMatchObject({status:'advanced',state:{phase:'needs-recovery'}});
        expect(await afterWrite.step(5,{rollbackAuthorized:true})).toEqual({status:'not-claimed'});
    } finally { await Promise.allSettled([admin,one,two].map(db=>db.$disconnect())); }
}, 15_000);
