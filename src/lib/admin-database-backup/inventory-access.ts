import 'server-only';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { PostgresControlRegistry, type RegistryView } from './control-registry';

type InventoryResult = { status: 'unavailable' } | { status: 'ready'; inventory: RegistryView };
const unavailable = { status: 'unavailable' } as const;
let registry: PostgresControlRegistry | undefined;

function parsePostgres(value: string | undefined) {
    if (!value) return null;
    const url = new URL(value);
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname || !url.username || url.hash) return null;
    const database = decodeURIComponent(url.pathname.slice(1));
    return database && !database.includes('/') ? { url, database } : null;
}

/** This is a read-only connector, not approval to invoke provider actions. */
export function parseInventoryConfig(env: NodeJS.ProcessEnv) {
    try {
        if (env.MRNODE_DATABASE_BACKUP_UI_ENABLED !== '1') return null;
        const control = parsePostgres(env.MRNODE_DATABASE_CONTROL_READ_URL);
        const app = parsePostgres(env.DATABASE_URL);
        const id = z.uuid().safeParse(env.MRNODE_DATABASE_CONTROL_INSTALLATION_ID);
        // A different database name and an independently provisioned role are required,
        // even when the test environments share an infrastructure provider.
        if (!control || !app || !id.success || control.database === app.database ||
            decodeURIComponent(control.url.username) === decodeURIComponent(app.url.username) ||
            !control.url.password || ['sslmode', 'sslaccept'].some(k => control.url.searchParams.getAll(k).length !== 1) ||
            control.url.searchParams.get('sslmode') !== 'require' ||
            control.url.searchParams.get('sslaccept') !== 'strict') return null;
        control.url.searchParams.set('connection_limit', '1');
        control.url.searchParams.set('connect_timeout', '3');
        control.url.searchParams.set('pool_timeout', '3');
        return { url: control.url.toString(), installationId: id.data };
    } catch { return null; }
}

export async function readDatabaseBackupInventory(): Promise<InventoryResult> {
    const config = parseInventoryConfig(process.env);
    if (!config) return unavailable;
    try {
        registry ??= new PostgresControlRegistry(new PrismaClient({ datasources: { db: { url: config.url } } }), config.installationId);
        const inventory = await registry.read();
        return inventory ? { status: 'ready', inventory } : unavailable;
    } catch {
        // Connection errors can contain deployment details. Do not return or log them here.
        return unavailable;
    }
}
