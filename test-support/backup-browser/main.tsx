import { createRoot } from 'react-dom/client';
import { DatabaseBackupScreen } from '../../src/app/dashboard/admin/backups/screen';
import type { BackupPanelAdapter } from '../../src/app/dashboard/admin/backups/action-panel';
import type { DatabaseCatalog } from '../../src/lib/admin-database-backup/catalog-policy';
import '../../src/app/globals.css';

let catalog: DatabaseCatalog = { revision: 1, activeDatabaseId: 'old', entries: [
    { id: 'old', label: 'Основна', state: 'active', revision: 1, managed: true, retentionHold: false },
    { id: 'spare', label: 'Окрема копія', state: 'restored', revision: 1, managed: true, retentionHold: false },
] };
let verifiedReceipt: string | null = null;
const demoContent = 'SYNTHETIC-BROWSER-FIXTURE-ONLY '.repeat(3);
const password = 'browser fixture only';

// Local-only browser fixture. Download goes through the real controller via
// loopback middleware with a synthetic owner and bytes. Other actions here
// remain UI simulations; separately tested PostgreSQL actions are not exposed.
const adapter: BackupPanelAdapter = {
    async stage(input) {
        if (input.password !== password || input.catalogRevision !== catalog.revision) return { status: 'denied' };
        if (await input.file.text() !== demoContent) return { status: 'invalid-file' };
        verifiedReceipt = crypto.randomUUID();
        return { status: 'verified', receiptId: verifiedReceipt };
    },
    async submit({ command, password: typed }) {
        if (command.kind === 'download') {
            const response = await fetch('/__mrnode_fixture/backup-download', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ command, password: typed }),
            });
            if (response.status === 403) return { status: 'denied' };
            if (!response.ok) return { status: 'unavailable' };
            return { status: 'accepted', download: await response.blob() };
        }
        if (typed !== password) return { status: 'denied' };
        if (command.catalogRevision !== catalog.revision) return { status: 'stale' };
        const revision = catalog.revision + 1;
        if (command.kind === 'restore-separate') {
            if (command.receiptId !== verifiedReceipt) return { status: 'denied' };
            verifiedReceipt = null;
            catalog = { ...catalog, revision, entries: [...catalog.entries,
                { id: 'from-file', label: 'Відновлена з файла', state: 'restored', managed: true, retentionHold: false, revision },
            ] };
        } else if (command.kind === 'switch') {
            const target = catalog.entries.find(e => e.id === command.toId && e.id === command.confirmation && e.revision === command.toRevision);
            if (!target || target.state === 'active' || command.fromId !== catalog.activeDatabaseId) return { status: 'denied' };
            catalog = { ...catalog, revision, activeDatabaseId: target.id, entries: catalog.entries.map(entry =>
                entry.id === target.id ? { ...entry, revision, state: 'active' } :
                    entry.id === command.fromId ? { ...entry, revision, state: 'retired', retentionHold: true } : entry) };
        } else if (command.kind === 'delete') {
            const target = catalog.entries.find(e => e.id === command.databaseId && e.id === command.confirmation && e.revision === command.databaseRevision);
            if (!target || target.id === catalog.activeDatabaseId || target.retentionHold || !target.managed) return { status: 'denied' };
            catalog = { ...catalog, revision, entries: catalog.entries.filter(e => e.id !== target.id) };
        } else {
            return { status: 'denied' };
        }
        return { status: 'accepted', catalog };
    },
};

createRoot(document.getElementById('root')!).render(
    <main className="p-3 sm:p-8">
        <p className="mb-3 text-sm">Ізольований стенд. Лише вигадані дані.</p>
        <DatabaseBackupScreen inventory={{ revision: catalog.revision, catalog, operation: null }} fixtureAdapter={adapter} />
    </main>,
);
