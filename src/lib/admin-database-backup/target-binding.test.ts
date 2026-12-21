import { generateKeyPairSync } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { authorizeBackupTarget, prepareBoundBackup, type ObservedBackupTarget, type ProvisionedBackupTarget } from './target-binding';
import type { RegistryView } from './control-registry';

vi.mock('server-only', () => ({}));

function fixture() {
    const destination = { host: 'source.fixture.invalid', port: 5432, database: 'same_name' };
    const inventory: RegistryView = { revision: 7, operation: null, catalog: {
        revision: 7, activeDatabaseId: 'original',
        entries: [{ id: 'original', label: 'Fixture', state: 'active', managed: true, retentionHold: false, revision: 4 }],
    } };
    const expected: ProvisionedBackupTarget = {
        entryId: 'original', entryRevision: 4, providerResource: 'fixture/source', destination,
    };
    const observed: ObservedBackupTarget = {
        binding: 'exclusive-direct', providerResource: 'fixture/source', destination: { ...destination },
    };
    return { inventory, expected, observed, destination };
}

it('authorizes only the exact active managed revision when provider and export destinations agree', () => {
    const f = fixture();
    expect(authorizeBackupTarget(f, f.destination)).toBe('original');
    expect(authorizeBackupTarget({ ...f, expected: { ...f.expected, entryRevision: 3 } }, f.destination)).toBeNull();
    expect(authorizeBackupTarget({ ...f, inventory: { ...f.inventory, revision: 8 } }, f.destination)).toBeNull();
    const duplicate = { ...f.inventory.catalog, entries: [...f.inventory.catalog.entries, ...f.inventory.catalog.entries] };
    expect(authorizeBackupTarget({ ...f, inventory: { ...f.inventory, catalog: duplicate } }, f.destination)).toBeNull();
});

it('rejects same-name databases independently on provider resource, host and port mismatch', () => {
    const f = fixture();
    expect(authorizeBackupTarget({ ...f, observed: null }, f.destination)).toBeNull();
    expect(authorizeBackupTarget({ ...f, expected: null }, f.destination)).toBeNull();
    expect(authorizeBackupTarget({ ...f, observed: { ...f.observed, providerResource: 'fixture/clone' } }, f.destination)).toBeNull();
    for (const destination of [{ ...f.destination, host: 'clone.fixture.invalid' }, { ...f.destination, port: 6432 }]) {
        expect(authorizeBackupTarget({ ...f, observed: { ...f.observed, destination } }, f.destination)).toBeNull();
        expect(authorizeBackupTarget(f, destination)).toBeNull();
    }
});

it('uses the exporter parser and refuses a different endpoint, TLS downgrade or connection override', () => {
    const f = fixture();
    const { privateKey: signingKey } = generateKeyPairSync('ed25519');
    const config = { ageRecipient: 'not used in identity test', signingKey,
        databaseUrl: 'postgresql://fixture:fixture@source.fixture.invalid/same_name?sslmode=verify-full' };
    expect(prepareBoundBackup(f, config)?.observedDatabaseId).toBe('original');
    for (const databaseUrl of [
        config.databaseUrl.replace('source.', 'clone.'),
        config.databaseUrl.replace('/same_name', ':6432/same_name'),
        config.databaseUrl.replace('verify-full', 'require'),
        config.databaseUrl + '&hostaddr=127.0.0.1',
    ]) {
        expect(prepareBoundBackup(f, { ...config, databaseUrl })).toBeNull();
    }
});
