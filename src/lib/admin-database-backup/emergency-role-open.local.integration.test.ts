// @vitest-environment node
import {randomUUID} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
import {createEmergencyPostgresRuntimeOpening} from './postgres-runtime-fence';
const enabled=process.env.MRNODE_LOCAL_DOWNLOAD_LEASE_FIXTURE==='1';
const client=(role:string,db:string)=>new PrismaClient({datasources:{db:{url:`postgresql://${role}:fixture-local-only@127.0.0.1:38535/${db}?sslmode=disable&connection_limit=1&connect_timeout=2`}}});
it.runIf(enabled)('opens only one isolated emergency runtime CONNECT and LOGIN using a non-superuser owner, never PUBLIC or restore login',async()=>{
    const id=randomUUID().replace(/-/g,'').slice(0,16),database='mrnode_restore_'+id,operator='qa_emergency_op_'+id,runtime='qa_emergency_rt_'+id,restore='mrnode_restore_role_'+id;
    const admin=client('qaprovision','postgres'),op=client(operator,database),app=client(runtime,database),old=client(restore,database);
    try{
        await admin.$executeRawUnsafe(`CREATE ROLE "${operator}" LOGIN CREATEROLE PASSWORD 'fixture-local-only'`);
        await admin.$executeRawUnsafe(`CREATE ROLE "${runtime}" NOLOGIN PASSWORD 'fixture-local-only'`);
        await admin.$executeRawUnsafe(`CREATE ROLE "${restore}" NOLOGIN PASSWORD 'fixture-local-only'`);
        await admin.$executeRawUnsafe(`GRANT "${runtime}" TO "${operator}" WITH ADMIN OPTION`);
        await admin.$executeRawUnsafe(`CREATE DATABASE "${database}" OWNER "${operator}"`);
        // PUBLIC blocked and dedicated roles closed; app role does not own DB.
        await op.$executeRawUnsafe(`REVOKE CONNECT ON DATABASE "${database}" FROM PUBLIC, "${runtime}", "${restore}"`);
        await op.$executeRaw`CREATE TABLE synthetic_data(value text)`;
        await op.$executeRaw`INSERT INTO synthetic_data VALUES('fictional only')`;
        await op.$executeRawUnsafe(`GRANT SELECT ON TABLE synthetic_data TO "${runtime}"`);
        const positive=vi.fn(async()=>true),refused=vi.fn(async()=>false);
        const denied=createEmergencyPostgresRuntimeOpening({control:op,databaseId:'restored',databaseName:database,restoreRole:restore,runtimeRole:runtime,operatorRole:operator,attest:positive,authorizeOpening:refused});
        await expect(denied.openOnce()).rejects.toThrow();await expect(denied.openOnce()).rejects.toThrow();
        expect(refused).toHaveBeenCalledOnce();expect(await denied.isOpenBeforeLaunch()).toBe(false);
        await expect(app.$queryRaw`SELECT 1`).rejects.toThrow();
        const approved=vi.fn(async()=>true),opening=createEmergencyPostgresRuntimeOpening({control:op,databaseId:'restored',databaseName:database,restoreRole:restore,runtimeRole:runtime,operatorRole:operator,attest:positive,authorizeOpening:approved});
        await opening.openOnce();expect(await opening.isOpenBeforeLaunch()).toBe(true);expect(approved).toHaveBeenCalledOnce();
        await expect(opening.openOnce()).rejects.toThrow();
        expect(await app.$queryRaw`SELECT value FROM synthetic_data`).toEqual([{value:'fictional only'}]);
        await expect(old.$queryRaw`SELECT 1`).rejects.toThrow();
        const [network]=await op.$queryRaw<Array<{runtime:boolean;restored:boolean;owner:string}>>`SELECT has_database_privilege(${runtime},current_database(),'CONNECT') AS runtime,
            has_database_privilege(${restore},current_database(),'CONNECT') AS restored,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()`;
        expect(network).toEqual({runtime:true,restored:false,owner:operator});
    }finally{await Promise.allSettled([app,old,op,admin].map(db=>db.$disconnect()));}
},30000);
