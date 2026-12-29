// @vitest-environment node
import {afterAll,describe,expect,it} from 'vitest';
import {PrismaClient} from '@prisma/client';
import {CAPACITY_SQL} from '../../../scripts/database-manager/postgres-operator.mjs';

// This suite may only execute on the job's named, isolated loopback PostgreSQL.
const url=new URL(process.env.DATABASE_URL||'postgresql://127.0.0.1:1/disabled');
const enabled=process.env.MRNODE_CAPACITY_TEST_DB==='1'&&url.hostname==='127.0.0.1'&&url.port==='55432'&&url.pathname==='/mrnode_capacity_test';
let db:PrismaClient|undefined;
describe.runIf(enabled)('fixed capacity query on isolated PostgreSQL',()=>{
    afterAll(async()=>{if(db)await db.$disconnect();});
    it('returns one complete numeric aggregate from a real read-only transaction',async()=>{
        db=new PrismaClient();
        const rows=await db.$transaction(async tx=>{
            await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
            return tx.$queryRawUnsafe<{snapshot:string}[]>(CAPACITY_SQL);
        });
        expect(rows).toHaveLength(1);
        const snapshot=JSON.parse(rows[0].snapshot);
        expect(snapshot).toMatchObject({database:'mrnode_capacity_test',user:'audit',readOnly:true,tls:false});
        expect(Object.keys(snapshot).sort()).toEqual(['count','database','observed','readOnly','tls','totalBytes','user']);
        expect(Number.isSafeInteger(snapshot.count)&&snapshot.count>0).toBe(true);
        expect(snapshot.observed).toBe(snapshot.count);
        expect(snapshot.totalBytes).toMatch(/^\d+$/);
        expect(Number.isSafeInteger(Number(snapshot.totalBytes))&&Number(snapshot.totalBytes)>0).toBe(true);
    });
});
