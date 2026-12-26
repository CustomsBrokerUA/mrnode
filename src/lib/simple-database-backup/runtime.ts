import 'server-only';
import bcrypt from 'bcryptjs';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { ADMIN_EMAIL } from '@/lib/admin-company-access';
import { staticBackupConfig } from './config';
import { createSimpleBackupController } from './controller';
import { BACKUP_IDENTITY_SQL, createEncryptedDatabaseBackup, readBackupDatabaseIdentity, sameBackupDatabaseIdentity } from './export';

const startupDatabaseUrl = process.env.DATABASE_URL;
const scopeKey = 'owner-database-backup-download';
const operation = 'owner-database-backup-attempt';
const ATTEMPT_WINDOW = 10 * 60_000;
const LEASE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 8;
type Owner = { id: string; email: string; sessionVersion: number };

export async function currentSimpleBackupOwner(): Promise<Owner | null> {
    if (process.env.MRNODE_SIMPLE_BACKUP_ENABLED !== '1') return null;
    const user = (await auth())?.user;
    const id = process.env.MRNODE_SIMPLE_BACKUP_OWNER_ID?.trim();
    if (!id || user?.id !== id || user.email !== ADMIN_EMAIL) return null;
    return db.user.findFirst({ where: { id, email: ADMIN_EMAIL }, select: { id: true, email: true, sessionVersion: true } });
}
export async function claimOwnerBackupOperation(owner: Owner) {
    try {
        return await db.$transaction(async tx => {
            const now = new Date();
            await tx.operationLock.deleteMany({ where: { scopeKey, expiresAt: { lt: now } } });
            // A unique existing lock serializes attempts across application processes.
            const lock = await tx.operationLock.create({ data: { scopeKey, operation, userId: owner.id, expiresAt: new Date(now.getTime()+LEASE_MS) }, select: { id: true } });
            const attempts = await tx.operationLog.count({ where: { operation, userId: owner.id, startedAt: { gte: new Date(now.getTime()-ATTEMPT_WINDOW) } } });
            if (attempts >= MAX_ATTEMPTS) {
                await tx.operationLock.delete({ where: { id: lock.id } });
                return { admitted: false as const, status: 429 as const };
            }
            await tx.operationLog.create({ data: { operation, status: 'attempted', userId: owner.id, startedAt: now } });
            return { admitted: true as const, release: async () => { await db.operationLock.deleteMany({ where: { id: lock.id, scopeKey } }); } };
        });
    } catch (e) {
        if (typeof e === 'object' && e !== null && 'code' in e && e.code === 'P2002') return { admitted: false as const, status: 409 as const };
        throw e;
    }
}
export async function checkSimpleBackupOwnerPassword(owner: Owner, password: string) {
    const row = await db.user.findFirst({ where: { id: owner.id, email: owner.email, sessionVersion: owner.sessionVersion }, select: { passwordHash: true } });
    return !!row?.passwordHash && await bcrypt.compare(password, row.passwordHash);
}
export async function handleSimpleBackupDownload(request: Request) {
    if (process.env.MRNODE_SIMPLE_BACKUP_ENABLED !== '1') return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
    const config = staticBackupConfig(process.env, startupDatabaseUrl);
    if (!config) return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});
    const controller = createSimpleBackupController({
        enabled: true, origin: config.origin, owner: currentSimpleBackupOwner, claim: claimOwnerBackupOperation,
        checkPassword: checkSimpleBackupOwnerPassword,
        generate: async signal => {
            // Both auth and dump use the same startup database connection identity.
            const actual = await db.$queryRaw<Array<{database:string;role:string}>>`SELECT current_database() AS database, current_user AS role`;
            if (actual.length !== 1 || actual[0].database !== config.database || actual[0].role !== config.sourceRole ||
                process.env.DATABASE_URL !== startupDatabaseUrl) throw new Error('Backup source not verified');
            if (config.renderTlsHost) {
                // Static SQL, never request or provider-supplied. Same DB role,
                // name, OID, PostgreSQL process start and server version.
                const internal = await db.$queryRawUnsafe<Array<{identity:string}>>(BACKUP_IDENTITY_SQL);
                const external = await readBackupDatabaseIdentity(config.exportConfig, signal);
                if (internal.length!==1 || !sameBackupDatabaseIdentity(internal[0].identity, external)) throw new Error('Backup source not verified');
            }
            return createEncryptedDatabaseBackup(config.exportConfig, signal);
        },
    });
    return controller(request);
}
