import { createPrivateKey } from 'node:crypto';
import { isAbsolute } from 'node:path';

/** No registry or second database: export exclusively the app's startup source.
 * Convert the same server-side URI to libpq's stricter certificate mode.
 * URLs are never accepted from the browser. */
export function staticBackupConfig(env: NodeJS.ProcessEnv, startupDatabaseUrl: string | undefined) {
    if (env.MRNODE_SIMPLE_BACKUP_ENABLED !== '1' || !startupDatabaseUrl ||
        env.DATABASE_URL !== startupDatabaseUrl) return null;
    try {
        const url = new URL(startupDatabaseUrl);
        const sourceRole = decodeURIComponent(url.username);
        const database = decodeURIComponent(url.pathname.slice(1));
        const allow = ['sslmode', 'sslaccept', 'sslcert', 'schema', 'connection_limit', 'pool_timeout', 'connect_timeout'];
        if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname || !sourceRole || !url.password ||
            !database || database.includes('/') || url.hash || url.hostname.includes('-pooler.') ||
            [...url.searchParams.keys()].some(k => !allow.includes(k) || url.searchParams.getAll(k).length !== 1) ||
            (url.searchParams.has('sslmode') && !['require', 'verify-full'].includes(url.searchParams.get('sslmode')!)) ||
            (url.searchParams.has('sslaccept') && url.searchParams.get('sslaccept') !== 'strict') ||
            (url.searchParams.get('schema') ?? 'public') !== 'public') return null;
        const caFile = env.MRNODE_SIMPLE_BACKUP_CA_FILE || undefined;
        if (caFile && (!isAbsolute(caFile) || caFile.includes('\x00'))) return null;
        if (url.searchParams.has('sslcert') && url.searchParams.get('sslcert') !== caFile) return null;
        const renderTlsHost = env.MRNODE_SIMPLE_BACKUP_RENDER_TLS_HOST?.trim() || undefined;
        if (renderTlsHost && (!/^dpg-[a-z0-9]+-a$/.test(url.hostname) ||
            renderTlsHost !== url.hostname + '.virginia-postgres.render.com')) return null;
        const pgDumpExecutable = env.MRNODE_SIMPLE_BACKUP_PG_DUMP || undefined;
        const psqlExecutable = env.MRNODE_SIMPLE_BACKUP_PSQL || undefined;
        const ageExecutable = env.MRNODE_SIMPLE_BACKUP_AGE || undefined;
        if ([pgDumpExecutable, ageExecutable, psqlExecutable].some(p => p && (!isAbsolute(p) || p.includes('\x00')))) return null;
        const origin = new URL(env.MRNODE_SIMPLE_BACKUP_ORIGIN ?? '');
        if (origin.protocol !== 'https:' || origin.origin !== env.MRNODE_SIMPLE_BACKUP_ORIGIN) return null;
        const ownerId = env.MRNODE_SIMPLE_BACKUP_OWNER_ID?.trim();
        const ageRecipient = env.MRNODE_SIMPLE_BACKUP_AGE_RECIPIENT ?? '';
        const signerPem = env.MRNODE_SIMPLE_BACKUP_SIGNER_PRIVATE_KEY ?? '';
        if (!ownerId || !/^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/.test(ageRecipient) || signerPem.length > 4096) return null;
        const signingKey = createPrivateKey(signerPem);
        if (signingKey.asymmetricKeyType !== 'ed25519') return null;
        if (renderTlsHost) url.hostname = renderTlsHost;
        url.search = '?sslmode=verify-full';
        return { origin: origin.origin, ownerId, sourceRole, database, renderTlsHost, exportConfig: {
            databaseUrl: url.toString(), databaseCaFile: caFile, pgDumpExecutable, ageExecutable, psqlExecutable,
            ageRecipient, signingKey
        }};
    } catch { return null; }
}
