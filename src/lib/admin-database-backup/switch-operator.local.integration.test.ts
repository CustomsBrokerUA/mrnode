import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { PostgresControlRegistry } from './control-registry';
import { executeSwitchStep, type SwitchStepReceipt } from './switch-operator';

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
        async function fixture() {
            const id = randomUUID();
            const catalog = {revision:0,activeDatabaseId:'old',entries:[
                {id:'old',label:'Fictional old',revision:0,state:'active',managed:true,retentionHold:false},
                {id:'new',label:'Fictional new',revision:0,state:'restored',managed:true,retentionHold:false},
            ]};
            await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${id}::uuid,${JSON.stringify(catalog)}::jsonb)`;
            const a = new PostgresControlRegistry(one,id), b = new PostgresControlRegistry(two,id);
            const start = await a.startSwitch({
                intent:{fromId:'old',toId:'new',toRevision:0,catalogRevision:0,confirmation:'new'},
                authorizedOwner:true,reauthenticated:true,deploymentSupported:true,expectedWorkerCount:1,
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
        expect(await failed.step(4,{rollbackAuthorized:true})).toMatchObject({status:'advanced',state:{phase:'verify-original'}});
        await failed.step(5,{rollbackAuthorized:true});
        expect(await failed.step(6,{rollbackAuthorized:true})).toMatchObject({status:'advanced',state:{phase:'rolled-back'}});
        expect((await failed.a.read())?.catalog.activeDatabaseId).toBe('old');

        const lostFence=await fixture();
        await lostFence.step(1); await lostFence.step(2); await lostFence.step(3);
        const neverOpen=vi.fn(async(c:Claim)=>receipt(c,{outcome:'opened'}));
        expect(await lostFence.step(4,{perform:neverOpen,verifyBeforeOpen:async c=>receipt(c,{originalWritesClosed:false})})).toEqual({status:'reconcile'});
        expect(neverOpen).not.toHaveBeenCalled();
        expect(await lostFence.step(4)).toEqual({status:'not-claimed'});

        const afterWrite=await fixture();
        await afterWrite.step(1); await afterWrite.step(2); await afterWrite.step(3);
        expect(await afterWrite.step(4,{perform:async c=>receipt(c,{outcome:'definitive-failure',targetWritesClosed:false})})).toMatchObject({status:'advanced',state:{phase:'needs-recovery'}});
        expect(await afterWrite.step(5,{rollbackAuthorized:true})).toEqual({status:'not-claimed'});
    } finally { await Promise.allSettled([admin,one,two].map(db=>db.$disconnect())); }
}, 15_000);
