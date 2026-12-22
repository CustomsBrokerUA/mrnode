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
import { createBackupDownloadController } from './download-controller';
import { createPostgresBackupLeaseAcquirer } from './postgres-backup-lease';
import {createBackupBindingProofIssuer,createBackupBindingProofResolver} from './backup-binding-proof';
import {createBackupProofClient,createBackupProofHandler} from './backup-proof-transport';
import { stageVerifiedDatabaseBackup, type VerifiedEncryptedBackup } from './import';
import { withBackupReauthentication } from './protected-command';
import { executeRegisteredPermanentPromotion } from './permanent-promotion-command';
import { ALL_RECOVERY_COVERAGE, RECOVERY_COVERAGE_VERSION } from './recovery-coverage';
import { PostgresBackupAttemptWindow } from './reauth-window';
import type { DeploymentObservation } from './switch-state';
import { SyntheticDatabase, type FixtureId } from '../../../test-support/database-switch-rehearsal';

const enabled = process.env.MRNODE_ADMIN_FLOW_REHEARSAL === '1';
const prefix = 'postgresql://audit@127.0.0.1:55432/';
const execFile = promisify(execFileCb);
const password = 'synthetic admin-flow password';
const owner = { id: 'synthetic-owner', email: 'owner@example.invalid', sessionVersion: 1 };
type CommandInput = Parameters<BackupPanelAdapter['submit']>[0];

function readBrowserFile(file: File): Promise<Buffer> {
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
    const proofControl=connect('mrnode_admin_flow_control');
    const primary = new SyntheticDatabase('original', 'admin'), restored = new SyntheticDatabase('restored', 'admin');
    const installation = randomUUID();
    const registry = new PostgresControlRegistry(control, installation);
    const proofRegistry=new PostgresControlRegistry(proofControl,installation);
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
    const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const createUrl = URL.createObjectURL, revokeUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn(() => 'blob:synthetic-admin-flow');
    URL.revokeObjectURL = vi.fn();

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

        const origin = 'https://backup-admin.fixture.invalid';
        const sourceName = 'mrnode_admin_flow_a';
        const destination = { host: '127.0.0.1', port: 55432, database: sourceName };
        const expected={entryId:'original',entryRevision:0,providerResource:'ci/admin-flow-source',destination};
        const {privateKey:proofPrivate,publicKey:proofPublic}=generateKeyPairSync('ed25519');
        const issuer=createBackupBindingProofIssuer({
            installationId:installation,operatorPrivateKey:proofPrivate.export({type:'pkcs8',format:'pem'}).toString(),
            provisionedTarget:id=>id===expected.entryId?expected:null,
            readInventory:()=>proofRegistry.read(),
            // Provisioned provider evidence synthetic; actual independent read
            // of the control catalog, signature, lease and pg_dump are real.
            observeTarget:async()=>({binding:'exclusive-direct',providerResource:expected.providerResource,destination}),
        });
        const callerToken='fixture-only-proof-transport-token-123456';
        const proofHandler=createBackupProofHandler({callerToken,issue:issuer});
        const requestProof=createBackupProofClient({operatorOrigin:'https://operator.fixture.invalid',callerToken,
            fetchImpl:(url,init)=>proofHandler(new Request(url,init))});
        const resolveTrustedBinding=createBackupBindingProofResolver({
            installationId:installation,operatorPublicKey:proofPublic.export({type:'spki',format:'pem'}).toString(),
            provisionedTarget:expected,exportConfig:{
                databaseUrl:prefix.replace('audit@','audit:synthetic@')+sourceName+'?sslmode=verify-full',
                databaseCaFile:ca,ageRecipient:recipient,signingKey:privateKey,
            },requestProof,
        });
        const handleDownload = createBackupDownloadController({
            enabled: true,
            trustedOrigin: origin,
            currentOwner: gate.currentOwner,
            reauthenticate: (input, dispatch) => withBackupReauthentication(input, gate, dispatch),
            acquireVerifiedTarget: createPostgresBackupLeaseAcquirer({
                control, installationId: installation,
                resolveTrustedBinding,
            }),
        });

        const adapter: BackupPanelAdapter = {
            permanentPromotionEnabled: true,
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
                if (input.command.kind === 'download') {
                    const response = await handleDownload(new Request(origin + '/fixture-only', {
                        method: 'POST',
                        headers: { Origin: origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
                        body: JSON.stringify(input),
                    }));
                    if (response.status !== 200) {
                        expect(response.headers.has('Content-Disposition')).toBe(false);
                        return { status: response.status === 429 ? 'throttled' : 'denied' };
                    }
                    expect(response.headers.get('Cache-Control')).toBe('no-store');
                    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="mrnode-backup.mrnode"');
                    downloaded = Buffer.from(await response.arrayBuffer());
                    expect(Number(response.headers.get('Content-Length'))).toBe(downloaded.length);
                    return { status: 'accepted', download: new Blob([Uint8Array.from(downloaded)]) };
                }
                if (input.command.kind === 'make-active-permanent') {
                    const auth = await executeRegisteredPermanentPromotion(input, { gate, registry });
                    return auth.status === 'submitted' && auth.result.decision === 'ready'
                        ? { status: 'accepted', catalog: auth.result.catalog }
                        : { status: 'denied' };
                }
                const auth = await withBackupReauthentication(input, gate, async (command): Promise<BackupPanelResult> => {
                    const current = await catalog();
                    if (command.catalogRevision !== current.revision) return { status: 'stale' };
                    const revision = current.revision + 1;
                    if (command.kind === 'restore-separate') {
                        const staged = receipts.get(command.receiptId);
                        if (!staged || current.entries.some(e => e.id === 'restored')) return { status: 'denied' };
                        receipts.delete(command.receiptId);
                        const payload = join(root, 'verified.age');
                        try {
                            await execFile(process.execPath, ['scripts/verify-encrypted-database-backup.mjs', signerFile, staged.path, payload], { timeout: 10_000 });
                            const age = spawn('/usr/bin/age', ['-d', '-i', idFile, payload], { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 });
                            const pg = spawn('/usr/bin/pg_restore', ['--dbname', 'mrnode_admin_flow_b', '--single-transaction', '--exit-on-error', '--no-owner', '--no-acl'], {
                                env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', PGHOST: '127.0.0.1', PGPORT: '55432', PGUSER: 'audit', PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca },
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
                            env: { NODE_ENV: 'test', PATH: '/usr/bin:/bin', PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca }, timeout: 10_000,
                        });
                        return { status: 'accepted', catalog: await fixtureCatalogChange(current, { ...current, revision, entries: current.entries.filter(e => e.id !== 'spare') }) };
                    }
                    if (command.kind !== 'switch') return { status: 'denied' };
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
                    const { operationId } = admitted;
                    let state = admitted.state;
                    async function observe(event: Omit<DeploymentObservation, 'revision'>) {
                        const next = await registry.recordObservation(operationId, { ...event, revision: state.revision });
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
        render(<DatabaseBackupScreen inventory={{ revision: 0, catalog: initial, operation: null }} fixtureAdapter={adapter} />);
        const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
        const confirm = (typed = password) => {
            fireEvent.change(screen.getByLabelText('Пароль MRNode'), { target: { value: typed } });
            fireEvent.submit(screen.getByRole('form', { name: 'Підтвердження дії з базою' }));
        };
        const code = (id: FixtureId | 'spare') => fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: id } });
        click('Зберегти зашифровану копію');
        confirm('incorrect fixture password');
        await screen.findByText('Дію не підтверджено. Перевір стан підключення перед повтором.');
        expect(downloaded).toBeUndefined();
        expect(anchor).not.toHaveBeenCalled();
        confirm();
        await screen.findByText('Завантаження копії запущено.', {}, { timeout: 15_000 });
        expect(downloaded?.subarray(0, 8).toString()).toBe('MRNODE01');
        expect(anchor).toHaveBeenCalledTimes(1);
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
        const liveCatalog = await catalog();
        const activeRevision = liveCatalog.entries.find(entry => entry.id === 'restored')!.revision;
        // Test-only trusted attestation. The same CI cluster holds both fixture DBs;
        // verified provider separation is modelled here, not claimed as tested.
        const asSnapshot = (source: Awaited<ReturnType<SyntheticDatabase['inspect']>>) => ({
            accounts: source.access.map(({ subject, allowed }) => ({
                subject, enabled: allowed, administrator: false, sessionVersion: 1, credentialEpoch: 1,
            })),
            grants: source.access.filter(({ allowed }) => allowed).map(({ subject }) => ({
                subject, company: 'synthetic-company', role: 'MEMBER',
            })),
        });
        const previous = asSnapshot(await primary.inspect());
        const active = asSnapshot(await restored.inspect());
        expect(active).toEqual(previous);
        await control.$executeRaw`
            INSERT INTO mrnode_control.recovery_authority
            (installation_id,access_epoch,complete,coverage_version,coverage_mask,snapshot)
            VALUES (${installation}::uuid,1,true,${RECOVERY_COVERAGE_VERSION},${ALL_RECOVERY_COVERAGE},${JSON.stringify(previous)}::jsonb)
        `;
        await control.$executeRaw`
            INSERT INTO mrnode_control.recovery_observation
            (installation_id,database_id,database_revision,access_epoch,checked_at,verified_separate_restore,
                 outside_database_instance,active_connection_healthy,candidate_snapshot)
            VALUES (${installation}::uuid,'restored',${activeRevision},1,now(),true,true,true,${JSON.stringify(active)}::jsonb)
        `;
        expect(screen.queryByRole('button', { name: 'Видалити Основна' })).toBeNull();
        click('Зробити поточну базу основною замість Основна'); code('original'); confirm();
        await screen.findByText('Поточну базу закріплено як основну. Попередню не видалено.', {}, { timeout: 15_000 });
        expect((await catalog()).activeDatabaseId).toBe('restored');
        expect((await catalog()).entries.find(x => x.id === 'original')?.retentionHold).toBe(false);
        expect((await primary.inspect()).record.length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: 'Видалити Відновлена' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Видалити Основна' })).toBeTruthy();
        const audits = await control.$queryRaw<Array<{ active_database_id: string; previous_database_id: string }>>`
            SELECT active_database_id, previous_database_id FROM mrnode_control.permanent_promotion_audit
            WHERE installation_id=${installation}::uuid
        `;
        expect(audits).toEqual([{active_database_id:'restored',previous_database_id:'original'}]);

        click('Перемкнутися на Основна'); code('original'); confirm();
        await screen.findByText('Робоча база на стенді: Основна.', {}, { timeout: 15_000 });
        expect((await primary.inspect()).workerCount).toBe(1);
        expect((await restored.inspect()).workerCount).toBe(0);
        click('Видалити Зайва копія'); code('spare'); confirm();
        await screen.findByText('Реєстр оновлено. Перевір робочу базу в списку.', {}, { timeout: 15_000 });
        expect(await countSpare()).toBe(0);
        expect((await catalog()).entries.map(e => e.id)).toEqual(['original', 'restored']);
        expect(anchor).toHaveBeenCalledTimes(1);
    } finally {
        anchor.mockRestore();
        URL.createObjectURL = createUrl; URL.revokeObjectURL = revokeUrl;
        await Promise.all([...Array.from(receipts.values(), x => x.release()), control.$disconnect(), proofControl.$disconnect(), primary.close(), restored.close()]);
        await rm(root, { recursive: true, force: true });
    }
}, 75_000);
