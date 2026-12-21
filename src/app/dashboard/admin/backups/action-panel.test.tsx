import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { Readable } from 'node:stream';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { decideDatabaseDeletion, type DatabaseCatalog } from '@/lib/admin-database-backup/catalog-policy';
import { stageVerifiedDatabaseBackup } from '@/lib/admin-database-backup/import';
import { withBackupReauthentication } from '@/lib/admin-database-backup/protected-command';
import type { BackupPanelAdapter, BackupPanelResult } from './action-panel';
import { DatabaseBackupScreen } from './screen';

const owner = { id: 'fixture-owner', email: 'fixture@example.invalid', sessionVersion: 1 };
const password = 'fixture password';
const key = generateKeyPairSync('ed25519');
const encryptedFixture = Buffer.from('age-encryption.org/v1\nonly-a-synthetic-fixture');
const sig = sign(null, Buffer.concat([Buffer.from('MRNODE-DB-BACKUP/v1\0'), createHash('sha256').update(encryptedFixture).digest()]), key.privateKey);
const fixtureEnvelope = Buffer.concat([Buffer.from('MRNODE01'), sig, encryptedFixture]);
const formName = 'Підтвердження дії з базою';

function testAdapter(isOwner = true) {
    let catalog: DatabaseCatalog = {
        revision: 1, activeDatabaseId: 'primary',
        entries: [
            { id: 'primary', label: 'Основна', managed: true, retentionHold: false, state: 'active', revision: 1 },
            { id: 'saved', label: 'Попередня', managed: true, retentionHold: true, state: 'retired', revision: 1 },
            { id: 'disposable', label: 'Тестова копія', managed: true, retentionHold: false, state: 'restored', revision: 1 },
        ],
    };
    const initial = catalog;
    const receipts = new Map<string, number>();
    const gate = {
        currentOwner: async () => isOwner ? owner : null,
        claimAttempt: async () => true,
        credentialFor: async () => ({ sessionVersion: 1, passwordHash: 'unused-fixture-hash' }),
        comparePassword: async (value: string) => value === password,
    };
    const bytesOf = (file: File) => new Promise<Buffer>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Fixture file could not be read'));
        reader.onload = () => resolve(Buffer.from(reader.result as ArrayBuffer));
        reader.readAsArrayBuffer(file);
    });
    const submit = vi.fn<BackupPanelAdapter['submit']>(async input => {
        const result = await withBackupReauthentication(input, gate, async (c): Promise<BackupPanelResult> => {
            if (c.catalogRevision !== catalog.revision) return { status: 'stale' };
            if (c.kind === 'download') return c.activeDatabaseId === catalog.activeDatabaseId
                ? { status: 'accepted', download: new Blob([Uint8Array.from(fixtureEnvelope)]) } : { status: 'stale' };
            const revision = catalog.revision + 1;
            if (c.kind === 'restore-separate') {
                if (receipts.get(c.receiptId) !== catalog.revision) return { status: 'denied' };
                receipts.delete(c.receiptId);
                catalog = { ...catalog, revision, entries: [...catalog.entries,
                    { id: 'uploaded', label: 'Відновлена з файла', managed: true, retentionHold: false, state: 'restored', revision },
                ] };
            } else if (c.kind === 'delete') {
                if (decideDatabaseDeletion({ authorizedOwner: true, reauthenticated: true, catalog, intent: c }) !== 'allowed') return { status: 'denied' };
                catalog = { ...catalog, revision, entries: catalog.entries.filter(e => e.id !== c.databaseId) };
            } else if (c.kind === 'switch') {
                const item = catalog.entries.find(e => e.id === c.toId && e.revision === c.toRevision);
                if (catalog.activeDatabaseId !== c.fromId || !item?.managed || !['restored', 'retired'].includes(item.state)) return { status: 'denied' };
                // This fixture models only the UI response. The separate PostgreSQL
                // rehearsal tests the real registry and writer fencing.
                catalog = { ...catalog, revision, activeDatabaseId: item.id, entries: catalog.entries.map(e =>
                    e.id === item.id ? { ...e, revision, state: 'active' } :
                        e.id === c.fromId ? { ...e, revision, state: 'retired', retentionHold: true } : e) };
            } else {
                return { status: 'denied' };
            }
            return { status: 'accepted', catalog };
        });
        return result.status === 'submitted' ? result.result : { status: 'denied' };
    });
    const stage = vi.fn<BackupPanelAdapter['stage']>(async input => {
        const receiptId = randomUUID();
        const result = await withBackupReauthentication({
            password: input.password, command: { kind: 'restore-separate', receiptId, catalogRevision: input.catalogRevision },
        }, gate, async () => {
            if (catalog.revision !== input.catalogRevision) return { status: 'unavailable' } as const;
            try {
                const staged = await stageVerifiedDatabaseBackup(Readable.from([await bytesOf(input.file)]), { trustedSigner: key.publicKey });
                await staged.release();
                receipts.set(receiptId, catalog.revision);
                return { status: 'verified', receiptId } as const;
            } catch { return { status: 'invalid-file' } as const; }
        });
        return result.status === 'submitted' ? result.result : { status: 'denied' };
    });
    render(<DatabaseBackupScreen inventory={{ revision: 1, catalog: initial, operation: null }} fixtureAdapter={{ submit, stage }} />);
    return { submit, stage, catalog: () => catalog };
}

function click(name: string) { fireEvent.click(screen.getByRole('button', { name })); }
function confirm(value = password) {
    const form = screen.getByRole('form', { name: formName });
    fireEvent.change(within(form).getByLabelText('Пароль MRNode'), { target: { value } });
    fireEvent.submit(form);
}
function upload(bytes = fixtureEnvelope) {
    const field = screen.getByLabelText('Файл копії');
    fireEvent.change(field, { target: { files: [new File([Uint8Array.from(bytes)], 'fixture.mrnode')] } });
}

describe('isolated backup admin controls', () => {
    it('starts a download only after the server verifies the password', async () => {
        const adapter = testAdapter();
        const previous = URL.createObjectURL;
        const revoke = URL.revokeObjectURL;
        const objectUrl = vi.fn(() => 'blob:synthetic-test');
        const anchor = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        URL.createObjectURL = objectUrl; URL.revokeObjectURL = vi.fn();
        try {
            click('Зберегти зашифровану копію');
            confirm('wrong password');
            await screen.findByRole('alert');
            expect(objectUrl).not.toHaveBeenCalled();
            confirm();
            await screen.findByText('Завантаження копії запущено.');
            expect(adapter.submit).toHaveBeenCalledTimes(2);
            expect(anchor).toHaveBeenCalledTimes(1);
        } finally { anchor.mockRestore(); URL.createObjectURL = previous; URL.revokeObjectURL = revoke; }
    });

    it('verifies a signed file, then restores separately with another confirmation', async () => {
        const adapter = testAdapter();
        click('Перевірити файл копії');
        upload();
        confirm();
        await screen.findByText('Файл перевірено. Базу ще не створено і робоче підключення не змінилось.');
        expect(adapter.submit).not.toHaveBeenCalled();
        confirm();
        await screen.findByText('Відновлена з файла');
        expect(adapter.catalog().activeDatabaseId).toBe('primary');
        expect(adapter.catalog().entries.some(e => e.id === 'uploaded')).toBe(true);
    });

    it('rejects an invalid file rather than creating a restore command', async () => {
        const adapter = testAdapter();
        click('Перевірити файл копії');
        upload(Buffer.from('invalid'));
        confirm();
        await screen.findByText('Файл не пройшов перевірку.');
        expect(adapter.submit).not.toHaveBeenCalled();
    });

    it('keeps safety warnings, rejects a wrong typed ID, switches and returns', async () => {
        const adapter = testAdapter();
        expect(screen.queryByRole('button', { name: 'Видалити Основна' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Видалити Попередня' })).toBeNull();
        click('Перемкнутися на Тестова копія');
        expect(screen.getByText(/Нові записи автоматично не перенесуться/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: 'wrong' } });
        confirm();
        await screen.findByRole('alert');
        expect(adapter.submit).not.toHaveBeenCalled();
        fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: 'disposable' } });
        confirm();
        await screen.findByText('Робоча база на стенді: Тестова копія.');
        click('Перемкнутися на Основна');
        fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: 'primary' } });
        confirm();
        await screen.findByText('Робоча база на стенді: Основна.');
        expect(adapter.catalog().activeDatabaseId).toBe('primary');
    });

    it('only deletes the exact eligible inactive fixture', async () => {
        const adapter = testAdapter();
        click('Видалити Тестова копія');
        expect(screen.getByText(/Видалення цієї бази не можна скасувати/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: 'disposable' } });
        confirm();
        await screen.findByText('Реєстр оновлено. Перевір робочу базу в списку.');
        expect(adapter.catalog().entries.map(e => e.id)).toEqual(['primary', 'saved']);
    });

    it('server-side owner check still stops actions if the screen is already open', async () => {
        const adapter = testAdapter(false);
        click('Видалити Тестова копія');
        fireEvent.change(screen.getByLabelText('Код бази'), { target: { value: 'disposable' } });
        confirm();
        await screen.findByRole('alert');
        expect(adapter.catalog().entries.map(e => e.id)).toEqual(['primary', 'saved', 'disposable']);
    });
});
