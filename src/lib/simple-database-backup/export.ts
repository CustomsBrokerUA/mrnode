import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, sign, type KeyObject } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('MRNODE01', 'ascii');
const DOMAIN = Buffer.from('MRNODE-DB-BACKUP/v1\x00', 'ascii');
const AGE_MARKER = Buffer.from('age-encryption.org/v1\n', 'ascii');
// Keep the packaged archive within the authenticated import limit, including the header.
const MAX_CIPHERTEXT = 256 * 1024 * 1024 - (MAGIC.length + 64);
const GENERATE_TIMEOUT_MS = 120_000;
const DOWNLOAD_TTL_MS = 300_000;
const CHILD_ENV = { NODE_ENV: 'production', PATH: '/usr/bin:/bin', HOME: '/nonexistent', LANG: 'C' } satisfies NodeJS.ProcessEnv;

export class DatabaseBackupError extends Error {
    readonly code: 'configuration' | 'unavailable' | 'expired';
    constructor(code: DatabaseBackupError['code']) {
        super('Database backup ' + code);
        this.name = 'DatabaseBackupError';
        this.code = code;
    }
}

export type DatabaseBackupConfig = {
    /** Server configuration only; never read from a request. */
    databaseUrl: string;
    /** Optional trusted CA bundle mounted by the operator, never a request field. */
    databaseCaFile?: string;
    /** Owner's age X25519 public recipient, never the private recovery key. */
    ageRecipient: string;
    /** Ed25519 archive signer; keep the trusted verification key separate. */
    signingKey: KeyObject;
    /** Fixed operator-provisioned absolute binary paths; never request fields. */
    pgDumpExecutable?: string;
    psqlExecutable?: string;
    ageExecutable?: string;
};

export type EncryptedDatabaseBackup = {
    contentLength: number;
    /** Opens the packaged ciphertext once; never holds the whole archive in memory. */
    openDownload: () => Readable;
    dispose: () => Promise<void>;
};

function postgresEnvironment(connection: string, caFile?: string): NodeJS.ProcessEnv {
    try {
        const url = new URL(connection);
        const database = decodeURIComponent(url.pathname.slice(1));
        const user = decodeURIComponent(url.username);
        const password = decodeURIComponent(url.password);
        const mode = url.searchParams.get('sslmode') || 'verify-full';
        if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname
            || !database || !user || !password || url.hash || [database, user, password].some(p => p.includes('\x00'))
            || database.includes('=') || database.includes('/') || database.length > 63
            || mode !== 'verify-full'
            || (caFile !== undefined && (!isAbsolute(caFile) || caFile.includes('\x00')))
            || url.searchParams.getAll('sslmode').length > 1
            || [...url.searchParams.keys()].some(k => !['sslmode', 'schema', 'connection_limit', 'pool_timeout'].includes(k))
            || (url.searchParams.get('schema') ?? 'public') !== 'public') {
            throw new Error();
        }
        if (url.port && (!/^\d{1,5}$/.test(url.port) || +url.port < 1 || +url.port > 65535)) {
            throw new Error();
        }
        return {
            ...CHILD_ENV,
            PGHOST: url.hostname.replace(/^\[|\]$/g, ''),
            PGPORT: url.port || '5432',
            PGDATABASE: database,
            PGUSER: user,
            PGPASSWORD: password,
            PGSSLMODE: mode,
            PGSSLROOTCERT: caFile ?? 'system',
            PGCONNECT_TIMEOUT: '5',
            PGOPTIONS: '-c default_transaction_read_only=on',
        };
    } catch {
        throw new DatabaseBackupError('configuration');
    }
}

/** Fixed non-sensitive read-only metadata. No row data, secrets or request SQL.
 * A provider-confirmed external Render address is admitted only when the exact
 * internal app connection returns the same identity immediately before export. */
export const BACKUP_IDENTITY_SQL = `SELECT json_build_array(current_database(), current_user,
    (SELECT oid::text FROM pg_database WHERE datname=current_database()),
    extract(epoch from pg_postmaster_start_time())::text,
    current_setting('server_version_num'))::text AS identity`;

export async function readBackupDatabaseIdentity(config: DatabaseBackupConfig, signal: AbortSignal): Promise<string> {
    const executable = config.psqlExecutable ?? '/usr/bin/psql';
    if (!isAbsolute(executable) || executable.includes('\x00') || signal.aborted) throw new DatabaseBackupError('configuration');
    const env = postgresEnvironment(config.databaseUrl, config.databaseCaFile);
    return new Promise((resolve, reject) => {
        execFile(executable, ['-XAt', '--no-password', '--set=ON_ERROR_STOP=1', '--command', BACKUP_IDENTITY_SQL],
            { env, timeout: 10000, maxBuffer: 4096, signal }, (error, stdout) => {
                const output = stdout.trim();
                if (error || signal.aborted || !output || output.includes('\n')) return reject(new DatabaseBackupError('unavailable'));
                try {
                    const identity=JSON.parse(output);
                    if (!Array.isArray(identity) || identity.length!==5 || identity.some(x=>typeof x!=='string')) throw new Error();
                    resolve(output);
                } catch { reject(new DatabaseBackupError('unavailable')); }
            });
    });
}

export function sameBackupDatabaseIdentity(internalIdentity: string, externalIdentity: string) {
    // Parse exact metadata because serialization whitespace can vary.
    try {
        const a=JSON.parse(internalIdentity),b=JSON.parse(externalIdentity);
        return Array.isArray(a)&&Array.isArray(b)&&a.length===5&&b.length===5&&
            a.every((x,i)=>typeof x==='string'&&x===b[i]);
    } catch { return false; }
}

/** Report only the exact server endpoint parsed for pg_dump, without credentials. */
export function backupDatabaseDestination(connection: string, caFile?: string) {
    const env = postgresEnvironment(connection, caFile);
    return { host: env.PGHOST!, port: Number(env.PGPORT), database: env.PGDATABASE! };
}

function success(child: ChildProcess): Promise<boolean> {
    return new Promise(resolve => {
        child.once('error', () => resolve(false));
        child.once('close', (code, signal) => resolve(code === 0 && signal === null));
    });
}

function stop(child: ChildProcess | undefined) {
    if (child?.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

export async function createEncryptedDatabaseBackup(
    config: DatabaseBackupConfig,
    requestSignal?: AbortSignal,
): Promise<EncryptedDatabaseBackup> {
    if (!/^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/.test(config.ageRecipient)
        || config.signingKey?.type !== 'private' || config.signingKey.asymmetricKeyType !== 'ed25519') {
        throw new DatabaseBackupError('configuration');
    }
    const pgEnv = postgresEnvironment(config.databaseUrl, config.databaseCaFile);
    const pgDumpExecutable = config.pgDumpExecutable ?? '/usr/bin/pg_dump';
    const ageExecutable = config.ageExecutable ?? '/usr/bin/age';
    if (![pgDumpExecutable, ageExecutable].every(p => isAbsolute(p) && !p.includes('\x00'))) throw new DatabaseBackupError('configuration');
    const deadline = AbortSignal.timeout(GENERATE_TIMEOUT_MS);
    const signal = requestSignal ? AbortSignal.any([requestSignal, deadline]) : deadline;
    if (signal.aborted) throw new DatabaseBackupError('unavailable');

    let folder: string | undefined;
    let dump: ChildProcess | undefined;
    let age: ChildProcess | undefined;
    const pending: Promise<unknown>[] = [];
    try {
        folder = await mkdtemp(join(tmpdir(), 'mrnode-db-backup-'));
        const dir = folder;
        const encrypted = join(dir, 'encrypted');
        if (signal.aborted) throw new DatabaseBackupError('unavailable');
        // Child env is deliberately explicit. Only pg_dump receives the database credentials.
        // Static-source backup contains the entire application database.
        dump = spawn(pgDumpExecutable, ['--format=custom', '--no-owner', '--no-privileges',
            '--no-password', '--lock-wait-timeout=5s'], {
            shell: false, cwd: dir, env: pgEnv, stdio: ['ignore', 'pipe', 'ignore'],
        });
        const dumpDone = success(dump);
        pending.push(dumpDone);
        age = spawn(ageExecutable, ['--encrypt', '--recipient', config.ageRecipient], {
            shell: false, cwd: dir, env: CHILD_ENV, stdio: ['pipe', 'pipe', 'ignore'],
        });
        const ageDone = success(age);
        pending.push(ageDone);

        // Plaintext exists only in anonymous pipes; the private temp file receives age output exclusively.
        const hash = createHash('sha256');
        let bytes = 0;
        let prefix = Buffer.alloc(0);
        const meter = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
                bytes += chunk.length;
                if (bytes > MAX_CIPHERTEXT) return callback(new DatabaseBackupError('unavailable'));
                if (prefix.length < AGE_MARKER.length) {
                    prefix = Buffer.concat([prefix, chunk.subarray(0, AGE_MARKER.length - prefix.length)]);
                    if (!AGE_MARKER.subarray(0, prefix.length).equals(prefix)) {
                        return callback(new DatabaseBackupError('unavailable'));
                    }
                }
                hash.update(chunk);
                callback(null, chunk);
            },
        });
        const input = pipeline(dump.stdout!, age.stdin!, { signal });
        const output = pipeline(age.stdout!, meter, createWriteStream(encrypted, { flags: 'wx', mode: 0o600 }), { signal });
        pending.push(input, output);
        const [dumpOK, ageOK] = await Promise.all([dumpDone, ageDone, input, output]);
        if (!dumpOK || !ageOK || signal.aborted || bytes <= AGE_MARKER.length) {
            throw new DatabaseBackupError('unavailable');
        }
        const signature = sign(null, Buffer.concat([DOMAIN, hash.digest()]), config.signingKey);
        const header = Buffer.concat([MAGIC, signature]);
        let disposed = false;
        let opened = false;
        let active: Readable | undefined;
        let cleanup: Promise<void> | undefined;
        const expiry = setTimeout(() => { void dispose().catch(() => {}); }, DOWNLOAD_TTL_MS);
        expiry.unref();
        function dispose() {
            if (cleanup) return cleanup;
            disposed = true;
            clearTimeout(expiry);
            active?.destroy();
            cleanup = rm(dir, { recursive: true, force: true });
            return cleanup;
        }
        return {
            contentLength: header.length + bytes,
            openDownload() {
                if (disposed || opened) throw new DatabaseBackupError('expired');
                opened = true;
                let file: Readable | undefined;
                const body = Readable.from((async function* () {
                    try {
                        yield header;
                        // Open only once the stream has a consumer.
                        file = createReadStream(encrypted);
                        yield* file;
                    } finally {
                        file?.destroy();
                    }
                })(), { objectMode: false });
                active = body;
                body.once('close', () => {
                    file?.destroy();
                    active = undefined;
                    void dispose().catch(() => {});
                });
                return body;
            },
            dispose,
        };
    } catch {
        stop(dump);
        stop(age);
        // Settle stream handles before deleting the encrypted scratch directory.
        dump?.stdout?.destroy();
        age?.stdin?.destroy();
        age?.stdout?.destroy();
        await Promise.allSettled(pending);
        if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
        throw new DatabaseBackupError('unavailable');
    }
}

