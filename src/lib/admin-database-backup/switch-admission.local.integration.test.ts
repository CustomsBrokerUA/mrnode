// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {runIndependentSwitchTick} from './switch-worker';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
it.runIf(enabled)('admits actual exact switch only with independent current backup, restored target and complete current access evidence',async()=>{
    const url=(role:string)=>'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control';
    const provision=new PrismaClient({datasources:{db:{url:url('qaprovision')}}});
    const admission=new PrismaClient({datasources:{db:{url:url('qa_switch')}}});
    const id=randomUUID();
    try{
        const registry=new PostgresControlRegistry(admission,id);
        const catalog={revision:0,activeDatabaseId:'source',entries:[
            {id:'source',label:'Synthetic source',revision:0,state:'active',managed:true,retentionHold:false},
            {id:'restored',label:'Synthetic target',revision:0,state:'restored',managed:true,retentionHold:false},
        ]};
        const snapshot={accounts:[{subject:'owner',enabled:true,sessionVersion:1,credentialEpoch:1,administrator:true}],grants:[]};
        await provision.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,revision,catalog) VALUES(${id}::uuid,0,${JSON.stringify(catalog)}::jsonb)`;
        const input={intent:{fromId:'source',toId:'restored',catalogRevision:0,toRevision:0,confirmation:'restored'},
            authorizedOwner:true,reauthenticated:true,deploymentSupported:true,expectedWorkerCount:0 as const};
        expect(await registry.startSwitchWithAuthority(input)).toEqual({decision:'needs-verified-restore'});
        await provision.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
            VALUES(${id}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},${ALL_RECOVERY_COVERAGE},${JSON.stringify(snapshot)}::jsonb)`;
        expect(await registry.startSwitchWithAuthority(input)).toEqual({decision:'needs-recovery-point'});
        await expect(admission.$executeRaw`INSERT INTO mrnode_control.switch_preflight(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            source_recovery_checked_at,target_checked_at,source_archive_downloadable,source_archive_restored_separately,target_isolated,target_schema_compatible,target_background_disabled,access_epoch,target_snapshot)
            VALUES(${id}::uuid,0,'source',0,'restored',0,clock_timestamp(),clock_timestamp(),true,true,true,true,true,1,${JSON.stringify(snapshot)}::jsonb)`).rejects.toThrow();
        await provision.$executeRaw`INSERT INTO mrnode_control.switch_preflight(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            source_recovery_checked_at,target_checked_at,source_archive_downloadable,source_archive_restored_separately,target_isolated,target_schema_compatible,target_background_disabled,access_epoch,target_snapshot)
            VALUES(${id}::uuid,0,'source',0,'restored',0,clock_timestamp()-interval '31 minutes',clock_timestamp(),true,true,true,true,true,1,${JSON.stringify(snapshot)}::jsonb)`;
        expect(await registry.startSwitchWithAuthority(input)).toEqual({decision:'needs-recovery-point'});
        await provision.$executeRaw`UPDATE mrnode_control.switch_preflight SET source_recovery_checked_at=clock_timestamp(),target_snapshot=${JSON.stringify({accounts:[],grants:[]})}::jsonb WHERE installation_id=${id}::uuid`;
        expect(await registry.startSwitchWithAuthority(input)).toEqual({decision:'needs-verified-restore'});
        await provision.$executeRaw`UPDATE mrnode_control.switch_preflight SET target_snapshot=${JSON.stringify(snapshot)}::jsonb WHERE installation_id=${id}::uuid`;
        expect(await registry.startSwitchWithAuthority(input)).toEqual({decision:'needs-verified-restore'});
        await provision.$executeRaw`INSERT INTO mrnode_control.switch_access_artifact(installation_id,catalog_revision,source_id,source_revision,target_id,target_revision,
            access_epoch,source_artifact_digest,target_artifact_digest,source_migration_digest,target_migration_digest,source_quiescent,target_quiescent,checked_at)
            VALUES(${id}::uuid,0,'source',0,'restored',0,1,${'a'.repeat(64)},${'b'.repeat(64)},${'c'.repeat(64)},${'c'.repeat(64)},true,true,clock_timestamp())`;
        expect(await registry.startSwitchWithAuthority(input)).toEqual({decision:'needs-verified-restore'});
        await provision.$executeRaw`UPDATE mrnode_control.switch_access_artifact SET target_artifact_digest=source_artifact_digest WHERE installation_id=${id}::uuid`;

        expect(await registry.startSwitchWithAuthority({...input,intent:{...input.intent,toRevision:1}})).not.toMatchObject({decision:'ready'});
        const [a,b]=await Promise.all([registry.startSwitchWithAuthority(input),registry.startSwitchWithAuthority(input)]);
        expect([a.decision,b.decision].sort()).toEqual(['ready','unavailable']);
        const current=await registry.read();
        expect(current?.catalog.activeDatabaseId).toBe('source');expect(current?.operation?.state.phase).toBe('freeze');
        // Provider receipts in this test are fictional; the independent
        // registry/claims/authority races use actual PostgreSQL.
        const tick=()=>runIndependentSwitchTick({registry,rollbackAuthorized:false,checkBeforeClaim:async()=> 'ready',
            verifyBeforeOpen:async()=>null,perform:async claim=>({
                operationId:claim.operationId,claimId:claim.claimId,revision:claim.state.revision,phase:claim.state.phase,
                outcome:claim.state.phase==='freeze'?'frozen':claim.state.phase==='activate-target'?'deployed':'verified',
                observedDatabaseId:claim.state.phase==='freeze'?'source':'restored',
                deploymentId:claim.state.phase==='freeze'?null:'fixture-deploy',originalWritesClosed:true,targetWritesClosed:true,workerCount:0,
            })});
        expect((await tick()).phase).toBe('activate-target');
        expect((await tick()).phase).toBe('verify-target');
        expect((await tick()).phase).toBe('open-target');
        const open=await registry.inspectSwitchStep();
        expect(open?.claimed).toBe(false);
        expect(await registry.verifyTargetAuthorizationAtOpen(open!.operationId,open!.state.revision)).toBe(false); // pre-freeze proof cannot open writes
        await provision.$executeRaw`UPDATE mrnode_control.switch_access_artifact SET checked_at=clock_timestamp() WHERE installation_id=${id}::uuid`;
        expect(await registry.verifyTargetAuthorizationAtOpen(open!.operationId,open!.state.revision)).toBe(true);
        await provision.$executeRaw`UPDATE mrnode_control.recovery_authority SET access_epoch=2 WHERE installation_id=${id}::uuid`;
        expect(await registry.verifyTargetAuthorizationAtOpen(open!.operationId,open!.state.revision)).toBe(false);
        expect((await tick()).status).toBe('reconcile');
        expect((await registry.inspectSwitchStep())?.claimed).toBe(false);
    }finally{await Promise.allSettled([provision.$disconnect(),admission.$disconnect()]);}
},15000);
