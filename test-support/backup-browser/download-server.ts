import { Readable } from 'node:stream';
import bcrypt from 'bcryptjs';
import { createBackupDownloadController } from '../../src/lib/admin-database-backup/download-controller';
import { withBackupReauthentication } from '../../src/lib/admin-database-backup/protected-command';
import type { RegistryView } from '../../src/lib/admin-database-backup/control-registry';

// This adapter exists only in the opt-in localhost browser fixture. The bytes
// are intentionally synthetic, not an archive; real export/restore is separate.
const origin = 'https://backup-browser.fixture.invalid';
const owner = { id: 'browser-owner', email: 'owner@fixture.invalid', sessionVersion: 1 };
const ownerNow = async () => owner;
const fixturePassword = 'browser fixture only';
const digest = bcrypt.hash(fixturePassword, 4);
const bytes = Buffer.from('SYNTHETIC-BROWSER-FIXTURE-ONLY '.repeat(3));
const inventory: RegistryView = { revision: 1, operation: null, catalog: {
    revision: 1, activeDatabaseId: 'old',
    entries: [{ id: 'old', label: 'Основна', state: 'active', revision: 1, managed: true, retentionHold: false }],
} };
const handle = createBackupDownloadController({
    enabled: true,
    trustedOrigin: origin,
    currentOwner: ownerNow,
    reauthenticate: (input, dispatch) => withBackupReauthentication(input, {
        currentOwner: ownerNow,
        claimAttempt: async () => true,
        credentialFor: async () => ({ sessionVersion: 1, passwordHash: await digest }),
        comparePassword: bcrypt.compare,
    }, dispatch),
    async acquireVerifiedTarget() {
        return { inventory, observedDatabaseId: 'old', lost: new AbortController().signal,
            generate: async () => ({ contentLength: bytes.length, openDownload: () => Readable.from([bytes]), dispose: async () => {} }),
            release: async () => 'verified' as const,
        };
    },
});

/** The local middleware checks the real browser's HTTP origin first. This
 * bridge only supplies the synthetic origin for the in-process controller. */
export async function runFixtureDownload(body: string) {
    return handle(new Request(origin + '/fixture-only', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
        body,
    }));
}
