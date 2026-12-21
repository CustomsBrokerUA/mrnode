// @vitest-environment node
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
import { expect, it, vi } from 'vitest';
import { prepareBoundBackup } from './target-binding';
import { stageVerifiedDatabaseBackup } from './import';
import { createBackupDownloadController } from './download-controller';
import { withBackupReauthentication } from './protected-command';
import type { RegistryView } from './control-registry';

vi.mock('server-only', () => ({}));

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

it.skipIf(!enabled)('downloads a real encrypted file through the owner controller and restores it only to a separate fixture', async () => {
    const ca = process.env.MRNODE_ENVELOPE_TEST_CA;
    if (!ca || !ca.startsWith('/')) throw new Error('Fixture TLS CA is required');
    const temp = await mkdtemp(join(tmpdir(), 'mrnode-envelope-test-'));
    const src = database(sourceName), dst = database(targetName);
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
        // This adapter is confined to a known local fixture database. It does not
        // implement the operational lease, provider identity, or HTTP route.
        const origin = 'https://fixture.invalid';
        const owner = { id: 'fixture-owner', email: 'owner@fixture.invalid', sessionVersion: 1 };
        const password = 'fixture download password';
        const revision = 1;
        const currentOwner = async () => owner;
        const passwordHash = await bcrypt.hash(password, 4);
        const credentialFor = async () => ({ sessionVersion: owner.sessionVersion, passwordHash });
        const inventory: RegistryView = { revision, operation: null, catalog: {
            revision, activeDatabaseId: sourceName,
            entries: [{ id: sourceName, label: 'Synthetic source', state: 'active', revision, managed: true, retentionHold: false }],
        } };
        const release = vi.fn(async () => 'verified' as const);
        const leaseSignal = new AbortController().signal;
        // Out-of-band binding is supplied by the isolated CI setup in this rehearsal.
        const destination = { host, port: Number(port), database: sourceName };
        const expected = { entryId: sourceName, entryRevision: revision, providerResource: 'fixture/source', destination };
        const bound = prepareBoundBackup({ inventory, expected, observed: {
            binding: 'exclusive-direct', providerResource: 'fixture/source', destination,
        } }, {
            databaseUrl: `postgresql://audit:fixture-only@${host}:${port}/${sourceName}?sslmode=verify-full`,
            databaseCaFile: ca, ageRecipient: stdout.trim(), signingKey: privateKey,
        });
        if (!bound) throw new Error('Fixture binding declined');
        const generate = vi.fn(bound.generate);
        const handle = createBackupDownloadController({
            enabled: true, trustedOrigin: origin, currentOwner,
            reauthenticate(input, dispatch) {
                return withBackupReauthentication(input, {
                    currentOwner, credentialFor, claimAttempt: async () => true,
                    comparePassword: (value, hash) => bcrypt.compare(value, hash),
                }, dispatch);
            },
            async acquireVerifiedTarget(intent, actor) {
                if (intent.activeDatabaseId !== sourceName || intent.catalogRevision !== revision || actor.id !== owner.id) return null;
                const rows = await src.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
                if (rows[0]?.name !== sourceName) return null;
                return { inventory, observedDatabaseId: bound.observedDatabaseId, lost: leaseSignal, generate, release };
            },
        });
        const submit = (value: string) => handle(new Request(origin + '/fixture-only', {
            method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
            body: JSON.stringify({ password: value, command: { kind: 'download', activeDatabaseId: sourceName, catalogRevision: revision } }),
        }));
        const denied = await submit('wrong fixture password');
        expect(denied.status).toBe(403);
        expect(denied.headers.has('Content-Disposition')).toBe(false);
        expect(generate).not.toHaveBeenCalled();

        const response = await submit(password);
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(response.status).toBe(200);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
        expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="mrnode-backup.mrnode"');
        expect(Number(response.headers.get('Content-Length'))).toBe(bytes.length);
        expect(release).toHaveBeenCalledTimes(1);
        expect(generate).toHaveBeenCalledTimes(1);
        expect(bytes.subarray(0, 8).toString('ascii')).toBe('MRNODE01');
        expect(bytes.includes(Buffer.from(fakeToken))).toBe(false);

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
            NODE_ENV: 'test', PATH: '/usr/bin:/bin', HOME: '/nonexistent', PGHOST: host, PGPORT: port,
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
    } finally {
        vi.unstubAllEnvs();
        await Promise.all([src.$disconnect(), dst.$disconnect()]);
        await rm(temp, { recursive: true, force: true });
    }
}, 45_000);
