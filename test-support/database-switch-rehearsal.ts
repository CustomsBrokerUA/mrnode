import { PrismaClient, type Prisma } from '@prisma/client';

/** CI-only harness. URLs and DB names are fixed and never accepted as inputs. */
export type FixtureId = 'original' | 'restored';
const databases: Record<FixtureId, string> = { original: 'mrnode_rehearsal_a', restored: 'mrnode_rehearsal_b' };
const adminDatabases: Record<FixtureId, string> = { original: 'mrnode_admin_flow_a', restored: 'mrnode_admin_flow_b' };
const fixturePrefix = 'postgresql://audit@127.0.0.1:55432/';

export class SyntheticDatabase {
    private readonly client: PrismaClient;
    private readonly dbName: string;
    constructor(readonly id: FixtureId, suite: 'switch' | 'admin' = 'switch') {
        const group = suite === 'admin' ? adminDatabases : databases;
        const flag = suite === 'admin' ? 'MRNODE_ADMIN_FLOW_REHEARSAL' : 'MRNODE_SWITCH_REHEARSAL';
        if (process.env[flag] !== '1' || !Object.hasOwn(group, id)) {
            throw new Error('Database rehearsal requires an isolated fixture');
        }
        this.dbName = group[id];
        this.client = new PrismaClient({ datasources: { db: { url: fixturePrefix + this.dbName + '?sslmode=disable' } } });
    }

    close() { return this.client.$disconnect(); }

    private async fence(db: Pick<Prisma.TransactionClient, '$queryRaw'>, exclusive: boolean) {
        const rows = exclusive
            ? await db.$queryRaw<FenceRow[]>`SELECT current_database() AS name, epoch, writable, worker
                FROM rehearsal.fence WHERE singleton FOR UPDATE`
            : await db.$queryRaw<FenceRow[]>`SELECT current_database() AS name, epoch, writable, worker
                FROM rehearsal.fence WHERE singleton FOR SHARE`;
        if (rows.length !== 1 || rows[0].name !== this.dbName) throw new Error('Wrong synthetic database');
        return rows[0];
    }

    async setWritable(allowed: boolean) {
        return this.client.$transaction(async tx => {
            const current = await this.fence(tx, true);
            await tx.$executeRaw`UPDATE rehearsal.fence SET epoch = ${current.epoch + 1},
                writable = ${allowed}, worker = ${allowed} WHERE singleton`;
            return current.epoch + 1;
        });
    }

    async inspect() {
        return this.client.$transaction(async tx => {
            const { epoch, writable, worker } = await this.fence(tx, false);
            const record = await tx.$queryRaw<Array<{ id: string; value: string }>>`
                SELECT id, value FROM rehearsal.record ORDER BY id`;
            const access = await tx.$queryRaw<Array<{ subject: string; allowed: boolean }>>`
                SELECT subject, allowed FROM rehearsal.access ORDER BY subject`;
            return { id: this.id, epoch, writable, workerCount: worker ? 1 : 0, record, access };
        });
    }

    // Every synthetic worker write holds a shared fence for its entire transaction.
    async save(epoch: number, id: string, value: string) {
        return this.client.$transaction(async tx => {
            const state = await this.fence(tx, false);
            if (!state.writable || !state.worker || state.epoch !== epoch) return false;
            await tx.$executeRaw`INSERT INTO rehearsal.record (id, value) VALUES (${id}, ${value})`;
            return true;
        });
    }

    /** Holds an already-admitted synthetic worker until the fixture releases it.
     * The row lock remains held through the final write and transaction commit.
     */
    async drainFixtureWorker(epoch: number, release: Promise<void>, onAdmitted: (pid: number) => void) {
        return this.client.$transaction(async tx => {
            const state = await this.fence(tx, false);
            if (!state.writable || !state.worker || state.epoch !== epoch) return false;
            const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
            onAdmitted(pid);
            await release;
            await tx.$executeRaw`INSERT INTO rehearsal.record (id, value)
                VALUES ('in-flight-during-freeze', 'committed before the freeze completed')`;
            return true;
        }, { timeout: 10000 });
    }

    async hasBlockedFenceRequest(workerPid: number) {
        const [{ waiting }] = await this.client.$queryRaw<Array<{ waiting: boolean }>>`
            SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                WHERE datname=current_database() AND ${workerPid}::int = ANY(pg_blocking_pids(pid)))
            AS waiting
        `;
        return waiting;
    }

    async revoke(epoch: number, subject: string) {
        return this.client.$transaction(async tx => {
            const state = await this.fence(tx, false);
            if (!state.writable || state.epoch !== epoch) return false;
            const updated = await tx.$executeRaw`UPDATE rehearsal.access SET allowed = false WHERE subject = ${subject}`;
            return updated === 1;
        });
    }
}

type FenceRow = { name: string; epoch: number; writable: boolean; worker: boolean };
