import {PrismaClient} from '@prisma/client';
import {expect,it,vi} from 'vitest';
vi.mock('server-only',()=>({}));
import {createPostgresRuntimeFence} from './postgres-runtime-fence';
const enabled=process.env.MRNODE_LOCAL_RUNTIME_FENCE_FIXTURE==='1';
const url=(user:string,db='postgres')=>'postgresql://'+user+':fixture-local-only@127.0.0.1:38534/'+db+'?sslmode=disable&connection_limit=1&connect_timeout=2';
const client=(user:string,db?:string)=>new PrismaClient({datasources:{db:{url:url(user,db)}}});
it.runIf(enabled)('requires exact inherited operator membership then fences a real stale runtime session',async()=>{
    const provision=client('qaprovision');
    const op=client('qa_render_operator');
    const runtime=client('qa_render_runtime','qa_render_fence');
    const reconnect=client('qa_render_runtime','qa_render_fence');
    const database=client('qa_render_operator','qa_render_fence');
    try{
        await provision.$executeRaw`CREATE ROLE qa_render_operator LOGIN CREATEROLE CREATEDB PASSWORD 'fixture-local-only'`;
        await provision.$executeRaw`GRANT CONNECT ON DATABASE postgres TO qa_render_operator`;
        await op.$executeRaw`CREATE ROLE qa_render_runtime LOGIN PASSWORD 'fixture-local-only'`;
        await op.$executeRaw`CREATE DATABASE qa_render_fence`;
        await database.$executeRaw`CREATE TABLE probe (n integer)`;
        await database.$executeRaw`GRANT SELECT, INSERT ON probe TO qa_render_runtime`;
        await runtime.$queryRaw`SELECT 1`;
        const fence=createPostgresRuntimeFence({control:op,databaseId:'fictional',runtimeRole:'qa_render_runtime',operatorRole:'qa_render_operator',attest:async()=>true});
        // As on hosted Render, the creator receives ADMIN but not inherited
        // membership. The primitive refuses to alter the login until provisioned.
        await expect(fence.close()).rejects.toThrow('Runtime fence unavailable');
        await runtime.$queryRaw`SELECT 1`;
        await op.$executeRaw`GRANT qa_render_runtime TO qa_render_operator WITH INHERIT TRUE, SET TRUE`;
        expect(await fence.isClosed()).toBe(false);
        const wrong=createPostgresRuntimeFence({control:op,databaseId:'fictional',runtimeRole:'qa_render_runtime',operatorRole:'qa_render_operator',attest:async()=>false});
        await expect(wrong.close()).rejects.toThrow();
        await runtime.$queryRaw`SELECT 1`;
        await fence.close();
        expect(await fence.isClosed()).toBe(true);
        await expect(runtime.$executeRaw`INSERT INTO probe VALUES (2)`).rejects.toThrow();
        await expect(reconnect.$queryRaw`SELECT 1`).rejects.toThrow();
        expect(await database.$queryRaw`SELECT * FROM probe`).toEqual([]);
    }finally{
        await Promise.allSettled([runtime,reconnect,database,op,provision].map(c=>c.$disconnect()));
    }
},15000);
