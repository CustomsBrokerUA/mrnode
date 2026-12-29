// @vitest-environment node
import {afterAll,describe,expect,it} from 'vitest';
import {PrismaClient} from '@prisma/client';
import {CAPACITY_SQL,ownerIdentitySql} from '../../../scripts/database-manager/postgres-operator.mjs';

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

describe.runIf(enabled)('exact configured owner identity on isolated PostgreSQL',()=>{
    afterAll(async()=>{if(db)await db.$disconnect();});
    it('accepts the configured BROKER owner and rejects wrong id, email, stale session or missing password',async()=>{
        db=new PrismaClient();
        const id='synthetic-owner-identity-fixture',email='owner-identity@example.invalid';
        const otherId='synthetic-admin-not-owner';
        try{
            await db.user.create({data:{id,email,role:'BROKER',sessionVersion:7,passwordHash:'synthetic-not-a-real-password-hash'}});
            await db.user.create({data:{id:otherId,email:'unrelated-admin@example.invalid',role:'ADMIN',sessionVersion:7,passwordHash:'synthetic-not-a-real-password-hash'}});
            const count=async(userId:string,mail:string,version:number)=>db!.$transaction(async tx=>{
                await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
                const rows=await tx.$queryRawUnsafe<{count:bigint}[]>(ownerIdentitySql(userId,mail,version));
                expect(rows).toHaveLength(1);return Number(rows[0].count);
            });
            expect(await count(id,email,7)).toBe(1);
            expect(await count(otherId,email,7)).toBe(0);
            expect(await count(id,'unrelated-admin@example.invalid',7)).toBe(0);
            expect(await count(id,email,6)).toBe(0);
            await db.user.update({where:{id},data:{passwordHash:null}});
            expect(await count(id,email,7)).toBe(0);
        }finally{
            await db.user.deleteMany({where:{id:{in:[id,otherId]}}});
        }
    });
});
