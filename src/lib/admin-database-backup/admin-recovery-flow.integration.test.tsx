import { execFile as execFileCb, spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';
import { fireEvent, render, screen } from '@testing-library/react';
import bcrypt from 'bcryptjs';
import { expect, it, vi } from 'vitest';
import { DatabaseBackupScreen } from '@/app/dashboard/admin/backups/screen';
import type { BackupPanelAdapter, BackupPanelResult } from '@/app/dashboard/admin/backups/action-panel';
import { decideDatabaseDeletion, type DatabaseCatalog } from './catalog-policy';
import { PostgresControlRegistry } from './control-registry';
import { createEncryptedDatabaseBackup } from './export';
import { stageVerifiedDatabaseBackup, type VerifiedEncryptedBackup } from './import';
import { withBackupReauthentication } from './protected-command';
import { PostgresBackupAttemptWindow } from './reauth-window';
import type { DeploymentObservation } from './switch-state';
import { recoverFromBackupScreen } from '../../../test-support/backup-browser/postgres-server';
import { SyntheticDatabase, type FixtureId } from '../../../test-support/database-switch-rehearsal';

const enabled = process.env.MRNODE_ADMIN_FLOW_REHEARSAL === '1';
const prefix = 'postgresql://audit@127.0.0.1:55432/';
const execFile = promisify(execFileCb);
const password = 'synthetic admin-flow password';
const owner = { id: 'synthetic-owner', email: 'owner@example.invalid', sessionVersion: 1 };
type CommandInput = Parameters<BackupPanelAdapter['submit']>[0];

function readBrowserFile(file: File): Promise<Buffer> {
    if (typeof file.arrayBuffer === 'function') return file.arrayBuffer().then(bytes => Buffer.from(bytes));
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Fixture file read failed'));
        reader.onload = () => resolve(Buffer.from(reader.result as ArrayBuffer));
        reader.readAsArrayBuffer(file);
    });
}

function settled(child: ReturnType<typeof spawn>, tool: string) {
    return new Promise<void>((resolve, reject) => {
        child.once('error', () => reject(new Error(`${tool} did not start`)));
        child.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`${tool} stopped: ${code ?? signal}`)));
    });
}

it.skipIf(!enabled)('connects backup UI actions to real isolated PostgreSQL and encrypted recovery', async () => {
    const ca = process.env.MRNODE_ENVELOPE_TEST_CA;
    if (!ca?.startsWith('/')) throw new Error('The fixture TLS CA is required');
    const root = await mkdtemp(join(tmpdir(), 'mrnode-admin-flow-'));
    const connect = (name: string) => new PrismaClient({ datasources: { db: { url: prefix + name + '?sslmode=disable' } } });
    const control = connect('mrnode_admin_flow_control');
    const primary = new SyntheticDatabase('original', 'admin'), restored = new SyntheticDatabase('restored', 'admin');
    const installation = randomUUID();
    const registry = new PostgresControlRegistry(control, installation);
    const limit = new PostgresBackupAttemptWindow(control, installation);
    const idFile = join(root, 'owner.agekey');
    const signerFile = join(root, 'signer.pem');
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const hash = await bcrypt.hash(password, 4);
    const gate = {
        currentOwner: async () => owner, claimAttempt: () => limit.claim(),
        credentialFor: async () => ({ sessionVersion: owner.sessionVersion, passwordHash: hash }), comparePassword: bcrypt.compare,
    };
    const initial: DatabaseCatalog = { revision: 0, activeDatabaseId: 'original', entries: [
        { id: 'original', label: 'Основна', state: 'active', managed: true, retentionHold: false, revision: 0 },
        { id: 'spare', label: 'Зайва копія', state: 'restored', managed: true, retentionHold: false, revision: 0 },
    ] };
    const receipts = new Map<string, VerifiedEncryptedBackup>();
    let downloaded: Buffer | undefined;
    const browserMode = Boolean(process.env.MRNODE_PLAYWRIGHT_MODULE);
    const anchor = browserMode ? null : vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL;
    if (!browserMode) {
        URL.createObjectURL = vi.fn(() => 'blob:synthetic-admin-flow');
        URL.revokeObjectURL = vi.fn();
    }

    // Fixture provisioning only. App/production catalog mutations are not wired here.
    async function fixtureCatalogChange(old: DatabaseCatalog, next: DatabaseCatalog) {
        const changed = await control.$executeRaw`
            UPDATE mrnode_control.registry SET catalog = ${JSON.stringify(next)}::jsonb, revision = ${next.revision}
            WHERE installation_id = ${installation}::uuid AND revision = ${old.revision} AND operation_id IS NULL
        `;
        if (changed !== 1) throw new Error('Fixture catalog was stale before mutation');
        return (await registry.read())!.catalog;
    }
    async function catalog() { return (await registry.read())!.catalog; }
    function choose(id: string) {
        if (id === 'original') return primary;
        if (id === 'restored') return restored;
        throw new Error('Unknown fixture database');
    }
    async function countSpare() {
        const rows = await control.$queryRaw<Array<{ count: bigint }>>`SELECT count(*) FROM pg_database WHERE datname = 'mrnode_admin_flow_spare'`;
        return Number(rows[0].count);
    }

    try {
        await control.$executeRaw`INSERT INTO mrnode_control.registry (installation_id, catalog)
            VALUES (${installation}::uuid, ${JSON.stringify(initial)}::jsonb)`;
        await execFile('/usr/bin/age-keygen', ['-o', idFile], { timeout: 10_000 });
        const recipient = (await execFile('/usr/bin/age-keygen', ['-y', idFile], { timeout: 10_000 })).stdout.trim();
        await writeFile(signerFile, publicKey.export({ type: 'spki', format: 'pem' }), { flag: 'wx', mode: 0o600 });
        await primary.setWritable(true);
        expect(await countSpare()).toBe(1);

        const adapter: BackupPanelAdapter = {
            async stage(input) {
                const receiptId = randomUUID();
                const auth = await withBackupReauthentication({ password: input.password, command: {
                    kind: 'restore-separate', receiptId, catalogRevision: input.catalogRevision,
                } }, gate, async () => {
                    if ((await catalog()).revision !== input.catalogRevision) return { status: 'unavailable' } as const;
                    try {
                        const staged = await stageVerifiedDatabaseBackup(Readable.from([await readBrowserFile(input.file)]), { trustedSigner: publicKey, stagingRoot: root });
                        receipts.set(receiptId, staged);
                        return { status: 'verified', receiptId } as const;
                    } catch { return { status: 'invalid-file' } as const; }
                });
                return auth.status === 'submitted' ? auth.result : { status: 'denied' };
            },
            async submit(input: CommandInput) {
                const auth = await withBackupReauthentication(input, gate, async (command): Promise<BackupPanelResult> => {
                    const current = await catalog();
                    if (command.catalogRevision !== current.revision) return { status: 'stale' };
                    const revision = current.revision + 1;
                    if (command.kind === 'download') {
                        if (command.activeDatabaseId !== 'original' || current.activeDatabaseId !== 'original') return { status: 'denied' };
                        const backup = await createEncryptedDatabaseBackup({
                            databaseUrl: prefix.replace('audit@', 'audit:synthetic@') + 'mrnode_admin_flow_a?sslmode=verify-full',
                            databaseCaFile: ca, ageRecipient: recipient, signingKey: privateKey,
                        });
                        try {
                            const chunks: Buffer[] = [];
                            for await (const chunk of backup.openDownload()) chunks.push(Buffer.from(chunk));
                            downloaded = Buffer.concat(chunks);
                        } finally { await backup.dispose(); }
                        return { status: 'accepted', download: new Blob([Uint8Array.from(downloaded!)]) };
                    }
                    if (command.kind === 'restore-separate') {
                        const staged = receipts.get(command.receiptId);
                        if (!staged || current.entries.some(e => e.id === 'restored')) return { status: 'denied' };
                        receipts.delete(command.receiptId);
                        const payload = join(root, 'verified.age');
                        try {
                            await execFile(process.execPath, ['scripts/verify-encrypted-database-backup.mjs', signerFile, staged.path, payload], { timeout: 10_000 });
                            const age = spawn('/usr/bin/age', ['-d', '-i', idFile, payload], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
                            const pg = spawn('/usr/bin/pg_restore', ['--dbname', 'mrnode_admin_flow_b', '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl'], {
                                env: { PATH: '/usr/bin:/bin', PGHOST: '127.0.0.1', PGPORT: '55432', PGUSER: 'audit', PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca },
                                stdio: ['pipe', 'ignore', 'ignore'], timeout: 10_000,
                            });
                            await Promise.all([settled(age, 'age'), settled(pg, 'pg_restore'), pipeline(age.stdout, pg.stdin)]);
                            // The restored fence is copied from the snapshot; close it
                            // in the isolated target before opening any simulated workers.
                            await restored.setWritable(false);
                            const a = await primary.inspect(), b = await restored.inspect();
                            expect(b.record).toEqual(a.record);
                            expect(b.access).toEqual(a.access);
                            expect(b.workerCount).toBe(0);
                            return { status: 'accepted', catalog: await fixtureCatalogChange(current, { ...current, revision, entries: [
                                ...current.entries, { id: 'restored', label: 'Відновлена', state: 'restored', managed: true, retentionHold: false, revision },
                            ] }) };
                        } finally { await staged.release(); await rm(payload, { force: true }); }
                    }
                    if (command.kind === 'delete') {
                        if (command.databaseId !== 'spare' || decideDatabaseDeletion({
                            authorizedOwner: true, reauthenticated: true, catalog: current, intent: command,
                        }) !== 'allowed') return { status: 'denied' };
                        // Only this literal disposable CI database is ever dropped.
                        await execFile('/usr/bin/dropdb', ['--host', '127.0.0.1', '--port', '55432', '--username', 'audit', '--no-password', 'mrnode_admin_flow_spare'], {
                            env: { PATH: '/usr/bin:/bin', PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca }, timeout: 10_000,
                        });
                        return { status: 'accepted', catalog: await fixtureCatalogChange(current, { ...current, revision, entries: current.entries.filter(e => e.id !== 'spare') }) };
                    }
                    const { fromId, toId, catalogRevision, toRevision, confirmation } = command;
                    const source = choose(fromId), target = choose(toId);
                    const from = await source.inspect(), to = await target.inspect(), at = Date.now();
                    const active = current.entries.find(e => e.id === fromId)!;
                    const admitted = await registry.startSwitch({
                        intent: { fromId, toId, catalogRevision, toRevision, confirmation },
                        authorizedOwner: true, reauthenticated: true, deploymentSupported: true, expectedWorkerCount: 1,
                        currentRecovery: { databaseId: fromId, databaseRevision: active.revision, checkedAtMs: at,
                            downloadable: Boolean(downloaded), testedRestoration: current.entries.some(e => e.id === 'restored') },
                        targetVerification: { databaseId: toId, databaseRevision: toRevision, checkedAtMs: at,
                            isolated: true, schemaCompatible: true, backgroundSyncDisabled: to.workerCount === 0 },
                    });
                    if (admitted.decision !== 'ready') return { status: 'denied' };
                    let state = admitted.state;
                    async function observe(event: Omit<DeploymentObservation, 'revision'>) {
                        const next = await registry.recordObservation(admitted.operationId, { ...event, revision: state.revision });
                        if (!next) throw new Error('Fixture registry refused an observation');
                        state = next;
                    }
                    await source.setWritable(false);
                    const frozen = await source.inspect();
                    expect(frozen.record).toEqual(to.record);
                    expect(frozen.access).toEqual(to.access);
                    await observe({ type: 'writes-frozen', observedDatabaseId: frozen.id, workerCount: frozen.workerCount });
                    await observe({ type: 'deployment-started' });
                    await observe({ type: 'healthy', observedDatabaseId: to.id, workerCount: to.workerCount });
                    await target.setWritable(true);
                    expect(await source.save(from.epoch, 'overlap', 'must not be written')).toBe(false);
                    const live = await target.inspect();
                    await observe({ type: 'writes-enabled', observedDatabaseId: live.id, workerCount: live.workerCount });
                    return { status: 'accepted', catalog: await catalog() };
                });
                return auth.status === 'submitted' ? auth.result : { status: 'denied' };
            },
        };
        if (browserMode) {
            const origin = 'http://127.0.0.1:33414';
            let verifiedBeforeRestore = false;
            let switched = false;
            let returned = false;
            const bytes = await recoverFromBackupScreen(33414, root, async req => {
                const headers = {'Cache-Control': 'no-store'};
                const json = (body: unknown, status = 200) => Response.json(body, {status, headers});
                if (req.method !== 'POST' || req.headers.get('origin') !== origin ||
                    req.headers.get('content-type') !== 'application/json') return json({status: 'denied'}, 403);
                const size = Number(req.headers.get('content-length'));
                if (!Number.isSafeInteger(size) || size < 1 || size > 100_000) return json({status:'denied'}, 413);
                const input = await req.json();
                if (input?.stage) {
                    const { password, catalogRevision, body } = input.stage;
                    if (typeof body !== 'string' || body.length > 90_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) {
                        return json({status:'invalid-file'});
                    }
                    const file = new File([Uint8Array.from(Buffer.from(body, 'base64'))], 'fixture.mrnode');
                    const result = await adapter.stage({file, password, catalogRevision});
                    if (result.status === 'verified') {
                        expect((await catalog()).entries.some(e => e.id === 'restored')).toBe(false);
                        verifiedBeforeRestore = true;
                    }
                    return json(result);
                }
                const result = await adapter.submit(input);
                if (result.status !== 'accepted') return json(result, result.status === 'stale' ? 409 : 403);
                if (input.command.kind === 'download') {
                    return new Response(Uint8Array.from(downloaded!), {headers: {
                        ...headers, 'Content-Type':'application/octet-stream', 'Content-Disposition':'attachment; filename="backup.mrnode"',
                    }});
                }
                if (input.command.kind === 'restore-separate') expect((await catalog()).activeDatabaseId).toBe('original');
                if (input.command.kind === 'switch') {
                    const toOriginal = input.command.toId === 'original';
                    expect((await primary.inspect()).workerCount).toBe(toOriginal ? 1 : 0);
                    expect((await restored.inspect()).workerCount).toBe(toOriginal ? 0 : 1);
                    if (toOriginal) returned = true; else switched = true;
                }
                return json(result);
            });
            expect(bytes).toEqual(downloaded);
            expect(verifiedBeforeRestore && switched && returned).toBe(true);
            expect(await countSpare()).toBe(0);
            expect((await catalog()).entries.map(e => e.id)).toEqual(['original', 'restored']);
        } else {
            render(<DatabaseBackupScreen inventory={{ revision: 0, catalog: initial, operation: null }} fixtureAdapter={adapter} />);
            const click = (name: string) => fireEvent.click(screen.getByRole('button', { name, exact: true }));
            const confirm = () => {
                fireEvent.change(screen.getByLabelText('Пароль MRNode'), { target: { value: password } });
                fireEvent.submit(screen.getByRole('form', { name: 'Підтвердження дії з базою' }));
            };
            const code = (id: FixtureId | 'spare') => fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: id } });
            click('Зберегти зашифровану копію');
            confirm();
            await screen.findByText('Завантаження копії запущено.', {}, { timeout: 15_000 });
            expect(downloaded?.subarray(0, 8).toString()).toBe('MRNODE01');
            click('Перевірити файл копії');
            fireEvent.change(screen.getByLabelText('Файл копії'), {
                target: { files: [new File([Uint8Array.from(downloaded!)], 'test.mrnode')] },
            });
            confirm();
            await screen.findByText('Файл перевірено. Базу ще не створено і робоче підключення не змінилось.', {}, { timeout: 15_000 });
            expect((await catalog()).entries.some(e => e.id === 'restored')).toBe(false);
            confirm();
            await screen.findByRole('button', { name: 'Перемкнутися на Відновлена' }, { timeout: 15_000 });
            expect((await catalog()).activeDatabaseId).toBe('original');
            click('Перемкнутися на Відновлена'); code('restored'); confirm();
            await screen.findByText('Робоча база на стенді: Відновлена.', {}, { timeout: 15_000 });
            expect((await primary.inspect()).workerCount).toBe(0);
            expect((await restored.inspect()).workerCount).toBe(1);
            click('Перемкнутися на Основна'); code('original'); confirm();
            await screen.findByText('Робоча база на стенді: Основна.', {}, { timeout: 15_000 });
            expect((await primary.inspect()).workerCount).toBe(1);
            expect((await restored.inspect()).workerCount).toBe(0);
            click('Видалити Зайва копія'); code('spare'); confirm();
            await screen.findByText('Реєстр оновлено. Перевір робочу базу в списку.', {}, { timeout: 15_000 });
            expect(await countSpare()).toBe(0);
            expect((await catalog()).entries.map(e => e.id)).toEqual(['original', 'restored']);
            expect(anchor).toHaveBeenCalledTimes(1);
        }
    } finally {
        anchor?.mockRestore();
        URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl;
        await Promise.all([...Array.from(receipts.values(), x => x.release()), control.$disconnect(), primary.close(), restored.close()]);
        await rm(root, { recursive: true, force: true });
    }
}, 100_000);
