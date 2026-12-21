// @vitest-environment node
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { downloadFromBackupScreen } from '../../../test-support/backup-browser/postgres-server';
import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { createEncryptedDatabaseBackup } from './export';
import { isolatedBackupDownloadHandler } from './isolated-download-http';
import { stageVerifiedDatabaseBackup } from './import';

const execFile = promisify(execFileCallback);
const enabled = process.env.MRNODE_ENCRYPTED_RECOVERY_REHEARSAL === '1';
const sourceName = 'mrnode_envelope_a', targetName = 'mrnode_envelope_b';
const host = '127.0.0.1', port = '55432';
const database = (name: string) => new PrismaClient({
    datasources: { db: { url: `postgresql://audit@${host}:${port}/${name}?sslmode=disable` } },
});

function childSuccess(tool: 'age' | 'pg_restore', child: ReturnType<typeof spawn>) {
    return new Promise<void>((resolve, reject) => {
        child.once('error', () => reject(new Error(`Fixture ${tool} could not start`)));
        child.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`Fixture ${tool} failed (status ${code ?? signal})`)));
    });
}

it.skipIf(!enabled)('exports and verifies a real encrypted file, restores with the source offline, and reads a saved synthetic token', async () => {
    const ca = process.env.MRNODE_ENVELOPE_TEST_CA;
    if (!ca || !ca.startsWith('/')) throw new Error('Fixture TLS CA is required');
    const temp = await mkdtemp(join(tmpdir(), 'mrnode-envelope-test-'));
    const src = database(sourceName), dst = database(targetName), control = database('postgres');
    let sourceDisabled = false;
    const identity = join(temp, 'identity.txt'), wrongIdentity = join(temp, 'wrong-identity.txt');
    const pem = join(temp, 'signer.pem'), envelope = join(temp, 'copy.mrnode'), payload = join(temp, 'copy.age');
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const fakeToken = 'FICTIONAL-TOKEN-NEVER-SENT-TO-CUSTOMS';
    const fixtureSecret = 'fixture-only-mrnode-crypto-never-used-by-live-app';
    try {
        vi.stubEnv('ENCRYPTION_KEY', fixtureSecret);
        vi.resetModules();
        const { encrypt } = await import('@/lib/crypto');
        const protectedToken = await encrypt(fakeToken);
        expect(protectedToken).not.toContain(fakeToken);
        await src.$executeRaw`CREATE TABLE public.recovery_fixture (id integer PRIMARY KEY, token text NOT NULL, note text NOT NULL)`;
        await src.$executeRaw`INSERT INTO public.recovery_fixture VALUES (1, ${protectedToken}, 'synthetic declaration')`;
        await execFile('/usr/bin/age-keygen', ['-o', identity], { timeout: 10_000 });
        await execFile('/usr/bin/age-keygen', ['-o', wrongIdentity], { timeout: 10_000 });
        const { stdout } = await execFile('/usr/bin/age-keygen', ['-y', identity], { timeout: 10_000 });
        const origin = 'http://127.0.0.1:33413';
        const owner = { id: 'synthetic-http-owner', email: 'owner@example.invalid', sessionVersion: 1 };
        const download = isolatedBackupDownloadHandler({ origin, gate: {
            currentOwner: async () => owner,
            claimAttempt: async () => true,
            credentialFor: async () => ({ sessionVersion: 1, passwordHash: 'unused-synthetic-hash' }),
            comparePassword: async (password) => password === 'synthetic-http-password',
        }, async resolve(input) {
            if (input.activeDatabaseId !== 'old' || input.catalogRevision !== 1) return { status: 'stale' };
            return { status: 'ready', generate: () => createEncryptedDatabaseBackup({
                databaseUrl: `postgresql://audit:fixture-only@${host}:${port}/${sourceName}?sslmode=verify-full`,
                databaseCaFile: ca, ageRecipient: stdout.trim(), signingKey: privateKey,
            }) };
        } });
        let bytes: Buffer;
        if (process.env.MRNODE_PLAYWRIGHT_MODULE) {
            bytes = await downloadFromBackupScreen(33413, temp, download);
        } else {
            const response = await download(new Request(origin + '/backup', {
                method: 'POST',
                headers: { origin, 'Content-Type': 'application/json' },
                body: JSON.stringify({ command: { kind: 'download', activeDatabaseId: 'old', catalogRevision: 1 }, password: 'synthetic-http-password' }),
            }));
            expect(response.status).toBe(200);
            expect(response.headers.get('cache-control')).toBe('private, no-store');
            expect(response.headers.get('content-disposition')).toBe('attachment; filename="backup.mrnode"');
            bytes = Buffer.from(await response.arrayBuffer());
            expect(bytes.length).toBe(Number(response.headers.get('content-length')));
        }
        expect(bytes.subarray(0, 8).toString('ascii')).toBe('MRNODE01');
        expect(bytes.includes(Buffer.from(fakeToken))).toBe(false);

        // Shut off only the hard-coded disposable source, after the file exists.
        // The operator performs the rest of this test through separate connections.
        await src.$disconnect();
        await control.$executeRaw`ALTER DATABASE mrnode_envelope_a WITH ALLOW_CONNECTIONS false`;
        sourceDisabled = true;
        const assertSourceOffline = async () => {
            const flags = await control.$queryRaw<Array<{ datallowconn: boolean }>>`
                SELECT datallowconn FROM pg_database WHERE datname = ${sourceName}`;
            expect(flags).toEqual([{ datallowconn: false }]);
            await expect(execFile('/usr/bin/psql', [
                '-X', '-w', '-h', host, '-p', port, '-U', 'audit', '-d', sourceName, '-c', 'SELECT 1',
            ], { timeout: 5_000, env: { PATH: '/usr/bin:/bin', LANG: 'C', PGSSLMODE: 'disable' } }))
                .rejects.toMatchObject({ code: 2, stderr: expect.stringMatching(/not currently accepting connections/) });
        };
        await assertSourceOffline();

        const tampered = Buffer.from(bytes);
        tampered[tampered.length - 1] ^= 1;
        await expect(stageVerifiedDatabaseBackup(Readable.from([tampered]), { trustedSigner: publicKey, stagingRoot: temp }))
            .rejects.toMatchObject({ code: 'invalid_backup' });
        await expect(stageVerifiedDatabaseBackup(Readable.from([bytes]), {
            trustedSigner: generateKeyPairSync('ed25519').publicKey, stagingRoot: temp,
        })).rejects.toMatchObject({ code: 'invalid_backup' });

        const staged = await stageVerifiedDatabaseBackup(Readable.from([bytes]), { trustedSigner: publicKey, stagingRoot: temp });
        try {
            expect(staged.status).toBe('verified_encrypted_envelope');
            await writeFile(envelope, await readFile(staged.path), { flag: 'wx', mode: 0o600 });
        } finally { await staged.release(); }
        await writeFile(pem, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx', mode: 0o600 });
        await execFile(process.execPath, ['scripts/verify-encrypted-database-backup.mjs', pem, envelope, payload], { timeout: 10_000 });
        await expect(execFile('/usr/bin/age', ['--decrypt', '-i', wrongIdentity, payload], { timeout: 10_000 }))
            .rejects.toMatchObject({ code: 1 });

        // The correct recovery key is supplied only in this isolated operator
        // process. Pipe decrypted bytes, never put a plaintext dump on disk.
        const decrypt = spawn('/usr/bin/age', ['--decrypt', '-i', identity, payload], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
        const restore = spawn('/usr/bin/pg_restore', [
            '--dbname', targetName, '--single-transaction', '--exit-on-error', '--no-owner', '--no-privileges', '--no-password',
        ], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 10_000, env: {
            PATH: '/usr/bin:/bin', HOME: '/nonexistent', PGHOST: host, PGPORT: port,
            PGUSER: 'audit', PGDATABASE: targetName, PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca,
        } });
        await Promise.all([childSuccess('age', decrypt), childSuccess('pg_restore', restore), pipeline(decrypt.stdout, restore.stdin)]);
        const rows = await dst.$queryRaw<Array<{ name: string; token: string; note: string }>>`
            SELECT current_database() AS name, token, note FROM public.recovery_fixture WHERE id = 1`;
        expect(rows).toEqual([{ name: targetName, token: protectedToken, note: 'synthetic declaration' }]);

        vi.stubEnv('ENCRYPTION_KEY', 'different-fixture-key-for-negative-test');
        vi.resetModules();
        await expect((await import('@/lib/crypto')).decrypt(rows[0].token)).rejects.toThrow();
        vi.stubEnv('ENCRYPTION_KEY', fixtureSecret);
        vi.resetModules();
        expect(await (await import('@/lib/crypto')).decrypt(rows[0].token)).toBe(fakeToken);
        await assertSourceOffline();
    } finally {
        vi.unstubAllEnvs();
        try {
            if (sourceDisabled) await control.$executeRaw`ALTER DATABASE mrnode_envelope_a WITH ALLOW_CONNECTIONS true`;
        } finally {
            await Promise.all([src.$disconnect(), dst.$disconnect(), control.$disconnect()]);
            await rm(temp, { recursive: true, force: true });
        }
    }
}, 85_000);
