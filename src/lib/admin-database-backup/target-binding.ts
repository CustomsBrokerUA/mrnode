import 'server-only';
import { backupDatabaseDestination, createEncryptedDatabaseBackup, type DatabaseBackupConfig } from './export';
import type { RegistryView } from './control-registry';

type Destination = ReturnType<typeof backupDatabaseDestination>;

export type ProvisionedBackupTarget = {
    entryId: string;
    entryRevision: number;
    /** Stable provider resource identity, independently provisioned outside PostgreSQL. */
    providerResource: string;
    destination: Destination;
};

export type ObservedBackupTarget = {
    /** Direct, exclusive endpoint for the provider resource, not shared or mutable routing. */
    binding: 'exclusive-direct';
    providerResource: string;
    destination: Destination;
};

type AuthorizationInput = {
    inventory: RegistryView;
    expected: ProvisionedBackupTarget | null;
    observed: ObservedBackupTarget | null;
};

const sameDestination = (first: Destination, second: Destination) =>
    !!first.host && !!first.database && Number.isSafeInteger(first.port) && first.port >= 1 && first.port <= 65535 &&
    first.host === second.host && first.port === second.port && first.database === second.database;

/** Internal only. The caller must hold the operation lease and get current attestation
 * from trusted out-of-band provisioning and provider routing metadata. No value may
 * be derived from a submitted database name, a SQL marker, or pg_control_system().
 * If the provider cannot attest exclusive direct endpoint binding, return no proof. */
export function authorizeBackupTarget(
    { inventory, expected, observed }: AuthorizationInput,
    destination: Destination,
): string | null {
    if (!expected?.providerResource || !observed || observed.binding !== 'exclusive-direct' ||
        observed.providerResource !== expected.providerResource ||
        inventory.operation !== null || inventory.revision !== inventory.catalog.revision ||
        inventory.catalog.activeDatabaseId !== expected.entryId ||
        !sameDestination(expected.destination, observed.destination) ||
        !sameDestination(expected.destination, destination)) return null;

    const matching = inventory.catalog.entries.filter(entry => entry.id === expected.entryId);
    const active = inventory.catalog.entries.filter(entry => entry.state === 'active');
    if (!expected.entryId || matching.length !== 1 || active.length !== 1 || active[0] !== matching[0] ||
        !matching[0].managed || matching[0].revision !== expected.entryRevision) return null;
    return expected.entryId;
}

/** Bind the actual pg_dump destination to the one attested under the lease.
 * The adapter must keep that lease until generation ends; this does not acquire one.
 * Only server-provisioned config reaches the exporter. There is no HTTP caller. */
export function prepareBoundBackup(input: AuthorizationInput, config: DatabaseBackupConfig) {
    try {
        const fixedConfig = Object.freeze({ ...config });
        const observedDatabaseId = authorizeBackupTarget(input,
            backupDatabaseDestination(fixedConfig.databaseUrl, fixedConfig.databaseCaFile));
        if (!observedDatabaseId) return null;
        return Object.freeze({
            observedDatabaseId,
            generate: (signal: AbortSignal) => createEncryptedDatabaseBackup(fixedConfig, signal),
        });
    } catch {
        // No connection, raw URL or credential leaves a failed proof.
        return null;
    }
}
