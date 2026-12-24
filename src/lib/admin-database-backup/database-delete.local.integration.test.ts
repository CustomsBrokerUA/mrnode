// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {runIndependentDeletion} from './database-delete-worker';
import {createDatabaseManagementClient,createDatabaseManagementOperatorHandler} from './database-management-transport';
import {ALL_RECOVERY_COVERAGE,RECOVERY_COVERAGE_VERSION} from './recovery-coverage';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
it.runIf(enabled)('blocks active and retained DB; deletion only after independent proof, unique claim and observed absence',async()=>{
    const url=(role:string)=>'postgresql://'+role+':fixture-local-only@127.0.0.1:38531/qa_control';
    const admin=new PrismaClient({datasources:{db:{url:url('qaprovision')}}}),operator=new PrismaClient({datasources:{db:{url:url('qa_switch')}}});
    const id=randomUUID(),registry=new PostgresControlRegistry(operator,id);
    const dbName='qa_delete_'+id.replace(/-/g,'').slice(0,16);
    const sourcePhys=new PrismaClient({datasources:{db:{url:'postgresql://qaprovision:fixture-local-only@127.0.0.1:38532/qa_physical'}}});
    const targetPhys=new PrismaClient({datasources:{db:{url:'postgresql://qaprovision:fixture-local-only@127.0.0.1:38533/qa_physical'}}});
    let dbCreated=false;
    const ident=async(db:PrismaClient)=>(await db.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text id FROM pg_control_system()`)[0].id;
    try{
        const catalog={revision:0,activeDatabaseId:'active',entries:[
            {id:'active',label:'Fictional active',state:'active',revision:0,managed:true,retentionHold:false},
            {id:'retained',label:'Fictional protected',state:'retired',revision:0,managed:true,retentionHold:true},
            {id:'unused',label:'Fictional unused',state:'restored',revision:0,managed:true,retentionHold:false},
        ]};
        await admin.$executeRaw`INSERT INTO mrnode_control.registry(installation_id,catalog) VALUES(${id}::uuid,${JSON.stringify(catalog)}::jsonb)`;
        const input=(databaseId:string)=>({intent:{databaseId,databaseRevision:0,catalogRevision:0,confirmation:databaseId},actorId:'owner',authorizedOwner:true,reauthenticated:true});
        expect(await registry.admitDeletion(input('active'))).toEqual({decision:'active'});
        expect(await registry.admitDeletion(input('retained'))).toEqual({decision:'protected'});
        expect(await registry.admitDeletion(input('unused'))).toEqual({decision:'unavailable'});
        const sourceResource='fixture-'+await ident(sourcePhys),targetResource='fixture-'+await ident(targetPhys);
        expect(sourceResource).not.toBe(targetResource);
        expect(dbName).toMatch(/^qa_delete_[a-f0-9]{16}$/);
        await targetPhys.$executeRawUnsafe(`CREATE DATABASE "${dbName}"`);dbCreated=true;
        // Isolated disposable target, no other login; real DROP DATABASE only
        // after exact fixture identity/registry proof. No use of real provider.
        await targetPhys.$executeRawUnsafe(`REVOKE CONNECT ON DATABASE "${dbName}" FROM PUBLIC`);
        await admin.$executeRaw`INSERT INTO mrnode_control.database_deletion_observation(installation_id,catalog_revision,database_id,database_revision,active_id,active_revision,
             target_resource,target_database,active_resource,checked_at,inactive_fenced,active_healthy,recovery_verified)
             VALUES(${id}::uuid,0,'unused',0,'active',0, ${targetResource},${dbName},${sourceResource},clock_timestamp(),true,true,true)`;
        const [a,b]=await Promise.all([registry.admitDeletion(input('unused')),registry.admitDeletion(input('unused'))]);
        expect([a.decision,b.decision].sort()).toEqual(['allowed','unavailable']);
        const admitted=a.decision==='allowed'?a:b;
        if(!('deletionId' in admitted)||!admitted.deletionId)throw new Error('Fixture deletion unavailable');
        expect((await registry.read())?.catalog.entries.find(e=>e.id==='unused')?.state).toBe('deleting');
        // Recheck by physical PG system identifier and exact disposable DB.
        // Drop through separate operator connection; independently verify absence.
        const remove=vi.fn(async(claim:{targetResource:string;targetDatabase:string})=>{
            expect(claim.targetResource).toBe(targetResource);expect(claim.targetDatabase).toBe(dbName);
            expect('fixture-'+await ident(targetPhys)).toBe(targetResource);
            await targetPhys.$executeRawUnsafe(`DROP DATABASE "${dbName}"`);dbCreated=false;
        });
        const observe=vi.fn(async()=>{
            const [status]=await targetPhys.$queryRaw<Array<{present:boolean;active:number}>>`
                SELECT EXISTS(SELECT 1 FROM pg_database WHERE datname=${dbName}) AS present,
                (SELECT count(*)::int FROM pg_stat_activity WHERE datname=${dbName}) AS active`;
            const activeHealthy=(await sourcePhys.$queryRaw<Array<{n:number}>>`SELECT 1 AS n`)[0].n===1;
            return {targetResource:'fixture-'+await ident(targetPhys),targetDatabase:dbName,activeId:'active',
                separatePhysical:'fixture-'+await ident(sourcePhys)!==targetResource,targetFenced:status.active===0,activeHealthy,
                activeRecoveryVerified:true,targetAbsent:!status.present}; // recovery proof is synthetic in this fixture
        });
        const args={registry,deletionId:admitted.deletionId,observe,removeExactInactiveTarget:remove};
        const results=await Promise.all([runIndependentDeletion(args),runIndependentDeletion(args)]);
        expect(results.sort()).toEqual(['complete','not-claimed']);
        expect(remove).toHaveBeenCalledOnce();
        const final=await registry.read();
        expect(final?.catalog.activeDatabaseId).toBe('active');
        expect(final?.catalog.entries.map(e=>e.id)).toEqual(['active','retained']);
        // Promotion removes exactly the old rollback hold only after separate
        // active recovery verification; exercize the private operator transport
        // using actual independent PostgreSQL, no production resources.
        const token='fictional-management-token-0123456789abcdef',origin='https://operator.fixture.invalid';
        const handler=createDatabaseManagementOperatorHandler({installationId:id,ownerId:'owner',callerToken:token,registry});
        const manage=createDatabaseManagementClient({installationId:id,operatorOrigin:origin,callerToken:token,fetchImpl:(url,init)=>handler(new Request(url,init))});
        const command={kind:'make-active-permanent' as const,activeDatabaseId:'active',activeRevision:0,retiredDatabaseId:'retained',retiredRevision:0,catalogRevision:2,confirmation:'retained'};
        const signal=new AbortController().signal;
        expect(await manage('other',command,signal)).toEqual({status:'unavailable'});
        expect(await manage('owner',command,signal)).toEqual({status:'needs-recovery-point'});
        const snapshot={accounts:[{subject:'owner',enabled:true,sessionVersion:1,credentialEpoch:1,administrator:true}],grants:[]};
        await admin.$executeRaw`INSERT INTO mrnode_control.recovery_authority(installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
          VALUES(${id}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},${ALL_RECOVERY_COVERAGE},${JSON.stringify(snapshot)}::jsonb)`;
        await admin.$executeRaw`INSERT INTO mrnode_control.recovery_observation(installation_id,database_id,database_revision,access_epoch,checked_at,
          verified_separate_restore,outside_database_instance,active_connection_healthy,candidate_snapshot)
          VALUES(${id}::uuid,'active',0,1,clock_timestamp(),true,true,true,${JSON.stringify(snapshot)}::jsonb)`;
        expect(await manage('owner',command,signal)).toEqual({status:'promoted'});
        const promoted=(await registry.read())?.catalog;
        expect(promoted?.activeDatabaseId).toBe('active');
        expect(promoted?.entries.find(e=>e.id==='retained')).toMatchObject({retentionHold:false,state:'retired',revision:3});
        expect(await manage('owner',{kind:'delete',databaseId:'retained',databaseRevision:3,catalogRevision:3,confirmation:'retained'},signal)).toEqual({status:'unavailable'});

    }finally{
        if(dbCreated&&/^qa_delete_[a-f0-9]{16}$/.test(dbName))await targetPhys.$executeRawUnsafe(`DROP DATABASE "${dbName}"`).catch(()=>{});
        await Promise.allSettled([admin.$disconnect(),operator.$disconnect(),sourcePhys.$disconnect(),targetPhys.$disconnect()]);
    }
},15000);
