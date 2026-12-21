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
const demoContent = 'SYNTHETIC-BROWSER-FIXTURE-ONLY';
const password = 'browser fixture only';

// Local-only browser fixture. The real verifier, authentication, registry and
// PostgreSQL are exercised separately; here the browser validates UI behavior.
const adapter: BackupPanelAdapter = {
    async stage(input) {
        if (input.password !== password || input.catalogRevision !== catalog.revision) return { status: 'denied' };
        if (await input.file.text() !== demoContent) return { status: 'invalid-file' };
        verifiedReceipt = crypto.randomUUID();
        return { status: 'verified', receiptId: verifiedReceipt };
    },
    async submit({ command, password: typed }) {
        if (typed !== password) return { status: 'denied' };
        if (command.catalogRevision !== catalog.revision) return { status: 'stale' };
        if (command.kind === 'download') return command.activeDatabaseId === catalog.activeDatabaseId
            ? { status: 'accepted', download: new Blob([demoContent], { type: 'application/octet-stream' }) }
            : { status: 'denied' };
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
