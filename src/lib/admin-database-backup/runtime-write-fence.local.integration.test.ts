import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';

const enabled = process.env.MRNODE_LOCAL_RUNTIME_FENCE_FIXTURE === '1';
const fixturePort = 38534;
function client(role: string, database: string) {
    return new PrismaClient({ datasources: { db: {
        // No inherited DATABASE_URL or provider credentials.
        url: 'postgresql://' + role + ':fixture-local-only@127.0.0.1:' + fixturePort + '/' + database
            + '?sslmode=disable&connection_limit=1&connect_timeout=2',
    } } });
}
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(r => { resolve = r; });
    return { promise, resolve };
}

// Proves a candidate database-level runtime fence in a disposable loopback
// cluster, not hosted permissions, live role migration or an operator adapter.
it.runIf(enabled)('closes the old runtime role, rolls back unfinished writes, keeps backup access and opens only the new role', async () => {
    const operator = client('qaprovision', 'postgres');
    const source = client('qaprovision', 'qa_fence_original');
    const target = client('qaprovision', 'qa_fence_restored');
    const web = client('qa_old_runtime', 'qa_fence_original');
    const worker = client('qa_old_runtime', 'qa_fence_original');
    const reconnect = client('qa_old_runtime', 'qa_fence_original');
    const backup = client('qa_backup_reader', 'qa_fence_original');
    const restored = client('qa_new_runtime', 'qa_fence_restored');
    const wrongTarget = client('qa_old_runtime', 'qa_fence_restored');
    const wrongSource = client('qa_new_runtime', 'qa_fence_original');
    const wrongBackup = client('qa_backup_reader', 'qa_fence_restored');
    const clients = [operator, source, target, web, worker, reconnect, backup, restored, wrongTarget, wrongSource, wrongBackup];
    const inserted = deferred(), finish = deferred();
    let unfinished: Promise<unknown> | undefined;
    try {
        await operator.$executeRaw`CREATE DATABASE qa_fence_original`;
        await operator.$executeRaw`CREATE DATABASE qa_fence_restored`;
        await operator.$executeRaw`CREATE ROLE qa_old_runtime LOGIN PASSWORD 'fixture-local-only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
        await operator.$executeRaw`CREATE ROLE qa_new_runtime NOLOGIN PASSWORD 'fixture-local-only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
        await operator.$executeRaw`CREATE ROLE qa_backup_reader LOGIN PASSWORD 'fixture-local-only' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`;
        await operator.$executeRaw`REVOKE ALL ON DATABASE qa_fence_original FROM PUBLIC`;
        await operator.$executeRaw`REVOKE ALL ON DATABASE qa_fence_restored FROM PUBLIC`;
        await operator.$executeRaw`REVOKE CONNECT ON DATABASE postgres FROM PUBLIC`;
        await operator.$executeRaw`REVOKE CONNECT ON DATABASE template1 FROM PUBLIC`;
        await operator.$executeRaw`GRANT CONNECT ON DATABASE qa_fence_original TO qa_old_runtime, qa_backup_reader`;
        await operator.$executeRaw`GRANT CONNECT ON DATABASE qa_fence_restored TO qa_new_runtime`;
        for (const db of [source, target]) {
            await db.$executeRaw`CREATE TABLE fixture(id int PRIMARY KEY, label text NOT NULL)`;
            await db.$executeRaw`INSERT INTO fixture VALUES (1,'fictional committed')`;
        }
        await source.$executeRaw`GRANT SELECT,INSERT,UPDATE,DELETE ON fixture TO qa_old_runtime`;
        await source.$executeRaw`GRANT SELECT ON fixture TO qa_backup_reader`;
        await target.$executeRaw`GRANT SELECT,INSERT,UPDATE,DELETE ON fixture TO qa_new_runtime`;
        const roles = await operator.$queryRaw<Array<{ name:string; login:boolean; privileged:boolean; member:boolean }>>`
            SELECT rolname AS name,rolcanlogin AS login,
                (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls) AS privileged,
                EXISTS(SELECT 1 FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid) AS member
            FROM pg_roles r WHERE rolname IN ('qa_old_runtime','qa_new_runtime','qa_backup_reader') ORDER BY rolname
        `;
        expect(roles).toEqual([
            {name:'qa_backup_reader',login:true,privileged:false,member:false},
            {name:'qa_new_runtime',login:false,privileged:false,member:false},
            {name:'qa_old_runtime',login:true,privileged:false,member:false},
        ]);
        const rows = async (db: PrismaClient) => db.$queryRaw<Array<{id:number;label:string}>>`SELECT * FROM fixture ORDER BY id`;
        const pid = async (db: PrismaClient) => (await db.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`)[0].pid;
        const webPid = await pid(web);
        let workerPid: number | undefined;
        unfinished = worker.$transaction(async tx => {
            workerPid = (await tx.$queryRaw<Array<{pid:number}>>`SELECT pg_backend_pid() AS pid`)[0].pid;
            await tx.$executeRaw`INSERT INTO fixture VALUES (2,'fictional uncommitted')`;
            inserted.resolve();
            await finish.promise;
            return tx.$executeRaw`INSERT INTO fixture VALUES (3,'must not commit')`;
        }, {timeout: 10_000}).then(() => 'committed', () => 'rolled-back');
        await inserted.promise;
        expect(await rows(backup)).toEqual([{id:1,label:'fictional committed'}]);
        await expect(wrongTarget.$queryRaw`SELECT 1`).rejects.toThrow();
        await expect(wrongBackup.$queryRaw`SELECT 1`).rejects.toThrow();
        await expect(restored.$queryRaw`SELECT 1`).rejects.toThrow();
        // Commit NOLOGIN first; only then stop exact already-admitted sessions.
        await operator.$executeRaw`ALTER ROLE qa_old_runtime NOLOGIN`;
        await expect(reconnect.$queryRaw`SELECT 1`).rejects.toThrow();
        const admitted = await operator.$queryRaw<Array<{pid:number}>>`
            SELECT pid FROM pg_stat_activity WHERE datname='qa_fence_original' AND usename='qa_old_runtime'
        `;
        expect(admitted.map(x=>x.pid).sort()).toEqual([webPid,workerPid!].sort());
        // Only the two PIDs proved to be this fixture's old runtime are targeted.
        for (const {pid:oldPid} of admitted) {
            const [result] = await operator.$queryRaw<Array<{stopped:boolean}>>`
                SELECT pg_terminate_backend(pid,5000) AS stopped FROM pg_stat_activity
                WHERE pid=${oldPid}::int AND datname='qa_fence_original' AND usename='qa_old_runtime'
            `;
            expect(result?.stopped).toBe(true);
        }
        finish.resolve();
        expect(await unfinished).toBe('rolled-back');
        await expect(web.$executeRaw`INSERT INTO fixture VALUES (4,'stale web')`).rejects.toThrow();
        await expect(worker.$executeRaw`INSERT INTO fixture VALUES (5,'stale worker')`).rejects.toThrow();
        const observeFence = async () => {
            const [state] = await operator.$queryRaw<Array<{closed:boolean;sessions:number;prepared:number}>>`
                SELECT NOT rolcanlogin AS closed,
                    (SELECT count(*)::int FROM pg_stat_activity WHERE usename='qa_old_runtime') AS sessions,
                    (SELECT count(*)::int FROM pg_prepared_xacts WHERE owner='qa_old_runtime') AS prepared
                FROM pg_roles WHERE rolname='qa_old_runtime'
            `;
            expect(state).toEqual({closed:true,sessions:0,prepared:0});
        };
        await vi.waitFor(observeFence, {timeout: 2000,interval: 25});
        expect(await rows(backup)).toEqual([{id:1,label:'fictional committed'}]);
        await expect(backup.$executeRaw`INSERT INTO fixture VALUES (6,'backup must not write')`).rejects.toThrow();
        expect(await rows(source)).toEqual([{id:1,label:'fictional committed'}]);
        // Only after the independently observed old fence is closed, open target.
        await observeFence();
        await operator.$executeRaw`ALTER ROLE qa_new_runtime LOGIN`;
        await expect(wrongSource.$queryRaw`SELECT 1`).rejects.toThrow();
        await restored.$executeRaw`INSERT INTO fixture VALUES (7,'fictional restored write')`;
        expect(await rows(target)).toEqual([{id:1,label:'fictional committed'},{id:7,label:'fictional restored write'}]);
        await expect(reconnect.$queryRaw`SELECT 1`).rejects.toThrow();
        await observeFence();
        expect(await rows(source)).toEqual([{id:1,label:'fictional committed'}]);
        expect(await rows(backup)).toEqual(await rows(source));
    } finally {
        finish.resolve();
        await Promise.allSettled([unfinished, ...clients.map(db=>db.$disconnect())]);
    }
}, 25_000);
