import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { access } from 'node:fs/promises';
import { PassThrough, Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEncryptedDatabaseBackup } from './export';

vi.mock('node:child_process', async original => {
    const actual = await original<typeof import('node:child_process')>();
    const spawn = vi.fn();
    return { ...actual, spawn, default: { ...actual, spawn } };
});

const spawnMock = vi.mocked(spawn);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const url = 'postgresql://backup:DEMO_SECRET%2F123@postgres.example.test:5433/mrnode?sslmode=verify-full';
const config = { databaseUrl: url, ageRecipient: 'age1' + 'q'.repeat(58), signingKey: privateKey };
const ciphertext = Buffer.from('age-encryption.org/v1\nsynthetic-ciphertext', 'ascii');
const plaintext = 'SYNTHETIC_PGDMP_ONLY';

type Trap = { folder: string; input: Buffer[]; killed: number[] };

function children(fail: 'dump' | 'age' | 'plaintext' | 'hang' | null = null): Trap {
    const trap: Trap = { folder: '', input: [], killed: [] };
    let count = 0;
    spawnMock.mockImplementation(((command: string, _args: string[], options: { cwd: string }) => {
        trap.folder = options.cwd;
        const pid = ++count;
        const isDump = command === '/usr/bin/pg_dump';
        const child = new EventEmitter() as EventEmitter & {
            pid: number; exitCode: number | null; signalCode: string | null;
            stdout: Readable | PassThrough; stdin?: PassThrough;
            kill: (s: string) => boolean;
        };
        child.pid = pid;
        child.exitCode = null;
        child.signalCode = null;
        child.stdout = isDump ? (fail === 'hang' ? new PassThrough() : Readable.from([Buffer.from(plaintext)])) : new PassThrough();
        const close = (code: number, sig: string | null = null) => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            child.exitCode = code;
            child.signalCode = sig;
            child.emit('close', code, sig);
        };
        child.kill = (sig) => { trap.killed.push(pid); close(137, sig); return true; };
        if (isDump) {
            child.stdout.once('end', () => close(fail === 'dump' ? 1 : 0));
        } else {
            child.stdin = new PassThrough();
            child.stdin.on('data', (c: Buffer) => trap.input.push(c));
            child.stdin.once('end', () => {
                (child.stdout as PassThrough).end(fail === 'plaintext' ? Buffer.from(plaintext) : ciphertext);
                close(fail === 'age' ? 1 : 0);
            });
        }
        return child;
    }) as unknown as typeof spawn);
    return trap;
}

async function readAll(body: Readable) {
    let result = Buffer.alloc(0);
    for await (const part of body) result = Buffer.concat([result, part]);
    return result;
}

describe('encrypted operator database backup', () => {
    beforeEach(() => { spawnMock.mockReset(); });
    afterEach(() => vi.restoreAllMocks());

    it('signs complete ciphertext and supplies the DB password only to pg_dump', async () => {
        const trap = children();
        const backup = await createEncryptedDatabaseBackup(config);
        expect(spawnMock.mock.calls.map(call => call[0])).toEqual(['/usr/bin/pg_dump', '/usr/bin/age']);
        const [pg, age] = spawnMock.mock.calls;
        expect(pg?.[1]).toContain('--format=custom');
        expect(pg?.[1]).toContain('--exclude-schema=mrnode_recovery_quarantine');
        expect(JSON.stringify(pg?.[1])).not.toContain('DEMO_SECRET');
        expect(pg?.[2]).toMatchObject({ shell: false, env: {
            PGPASSWORD: 'DEMO_SECRET/123', PGSSLROOTCERT: 'system', PGSSLMODE: 'verify-full',
            PGHOST: 'postgres.example.test', PGPORT: '5433',
        }, stdio: ['ignore', 'pipe', 'ignore'] });
        expect(JSON.stringify(age)).not.toContain('DEMO_SECRET');
        expect(Buffer.concat(trap.input).toString()).toBe(plaintext);
        const bytes = await readAll(backup.openDownload());
        await backup.dispose();
        expect(bytes.length).toBe(backup.contentLength);
        expect(bytes.subarray(0, 8).toString()).toBe('MRNODE01');
        expect(bytes.subarray(72)).toEqual(ciphertext);
        expect(bytes.includes(Buffer.from(plaintext))).toBe(false);
        const message = (data: Buffer) => Buffer.concat([Buffer.from('MRNODE-DB-BACKUP/v1\x00'), createHash('sha256').update(data).digest()]);
        expect(verify(null, message(bytes.subarray(72)), publicKey, bytes.subarray(8, 72))).toBe(true);
        expect(verify(null, message(bytes.subarray(72, -1)), publicKey, bytes.subarray(8, 72))).toBe(false);
        expect(() => backup.openDownload()).toThrow('expired');
        await expect(access(trap.folder)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it.each(['dump', 'age', 'plaintext'] as const)('fails closed and cleans scratch on %s failure', async fail => {
        const trap = children(fail);
        await expect(createEncryptedDatabaseBackup(config)).rejects.toMatchObject({ code: 'unavailable' });
        await expect(access(trap.folder)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('stops and cleans both processes when the request is canceled', async () => {
        const trap = children('hang');
        const controller = new AbortController();
        const running = createEncryptedDatabaseBackup(config, controller.signal);
        const assertion = expect(running).rejects.toMatchObject({ code: 'unavailable' });
        await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(2));
        controller.abort();
        await assertion;
        expect(trap.killed.sort()).toEqual([1, 2]);
        await expect(access(trap.folder)).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('rejects unsafe settings before any child is started', async () => {
        await expect(createEncryptedDatabaseBackup({ ...config, ageRecipient: '-test' })).rejects.toMatchObject({ code: 'configuration' });
        await expect(createEncryptedDatabaseBackup({ ...config, signingKey: publicKey })).rejects.toMatchObject({ code: 'configuration' });
        for (const unsafeMode of ['disable', 'require', 'verify-ca']) {
            await expect(createEncryptedDatabaseBackup({ ...config, databaseUrl: url.replace('verify-full', unsafeMode) })).rejects.toMatchObject({ code: 'configuration' });
        }
        await expect(createEncryptedDatabaseBackup({ ...config, databaseCaFile: 'relative.pem' })).rejects.toMatchObject({ code: 'configuration' });
        expect(spawnMock).not.toHaveBeenCalled();
    });
});

