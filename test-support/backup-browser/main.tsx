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
        } else {
            const target = catalog.entries.find(e => e.id === command.databaseId && e.id === command.confirmation && e.revision === command.databaseRevision);
            if (!target || target.id === catalog.activeDatabaseId || target.retentionHold || !target.managed) return { status: 'denied' };
            catalog = { ...catalog, revision, entries: catalog.entries.filter(e => e.id !== target.id) };
        }
        return { status: 'accepted', catalog };
    },
};

// This client path is enabled only inside the loopback browser rehearsal.
const postgresFixture = location.hostname === '127.0.0.1' && new URLSearchParams(location.search).get('postgres-fixture') === '1';
const adminFlow = postgresFixture && new URLSearchParams(location.search).get('admin-flow') === '1';
if (adminFlow) catalog = { revision: 0, activeDatabaseId: 'original', entries: [
    { id: 'original', label: 'Основна', state: 'active', revision: 0, retentionHold: false, managed: true },
    { id: 'spare', label: 'Зайва копія', state: 'restored', revision: 0, retentionHold: false, managed: true },
] };

async function postFixture(input: unknown) {
    return fetch('/__fixture/backup-download', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        cache: 'no-store', redirect: 'error', credentials: 'same-origin',
    });
}

const postgresAdapter: BackupPanelAdapter = {
    async stage({file, password, catalogRevision}) {
        if (!adminFlow || file.size > 64 * 1024) return { status: 'unavailable' };
        const body = btoa(Array.from(new Uint8Array(await file.arrayBuffer()), byte => String.fromCharCode(byte)).join(''));
        const response = await postFixture({stage: {password, catalogRevision, body}});
        return response.ok ? await response.json() : {status: response.status === 403 ? 'denied' : 'unavailable'};
    },
    async submit(input) {
        if (!adminFlow && input.command.kind !== 'download') return { status: 'unavailable' };
        const response = await postFixture(input);
        if (adminFlow && response.ok && input.command.kind !== 'download') return await response.json();
        if (response.status === 403) return { status: 'denied' };
        if (response.status === 409) return { status: 'stale' };
        if (response.status === 429) return { status: 'busy' };
        if (!response.ok || response.headers.get('content-type') !== 'application/octet-stream') return { status: 'unavailable' };
        return { status: 'accepted', download: await response.blob() };
    },
};

createRoot(document.getElementById('root')!).render(
    <main className="p-3 sm:p-8">
        <p className="mb-3 text-sm">Ізольований стенд. Лише вигадані дані.</p>
        <DatabaseBackupScreen inventory={{ revision: catalog.revision, catalog, operation: null }} fixtureAdapter={postgresFixture ? postgresAdapter : adapter} />
    </main>,
);
