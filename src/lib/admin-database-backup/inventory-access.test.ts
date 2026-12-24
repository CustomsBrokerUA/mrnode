import { describe, expect, it, vi } from 'vitest';
const deps = vi.hoisted(() => ({ constructor: vi.fn(), read: vi.fn() }));
vi.mock('@prisma/client', () => ({
    PrismaClient: class { constructor(input: unknown) { deps.constructor(input); } },
}));
vi.mock('./control-registry', () => ({
    PostgresControlRegistry: class { read = deps.read; },
}));
import { parseInventoryConfig, readDatabaseBackupInventory } from './inventory-access';

const base = {
    NODE_ENV: 'test' as const,
    MRNODE_DATABASE_BACKUP_UI_ENABLED: '1',
    MRNODE_DATABASE_CONTROL_INSTALLATION_ID: '54963df5-3199-45f5-9c43-faf6a2342097',
    MRNODE_DATABASE_CONTROL_READ_URL: 'postgresql://readonly:synthetic@control.example.invalid/control?sslmode=require&sslaccept=strict',
    DATABASE_URL: 'postgresql://web@db.example.invalid/app',
};

describe('independent inventory connector', () => {
    it('limits the separate pool and requires strict TLS', () => {
        const config = parseInventoryConfig(base);
        expect(config?.installationId).toBe(base.MRNODE_DATABASE_CONTROL_INSTALLATION_ID);
        const url = new URL(config!.url);
        expect(url.searchParams.get('connection_limit')).toBe('1');
        expect(url.searchParams.get('connect_timeout')).toBe('3');
        expect(url.searchParams.get('sslaccept')).toBe('strict');
    });
    it.each([
        { MRNODE_DATABASE_BACKUP_UI_ENABLED: '0' },
        { MRNODE_DATABASE_CONTROL_INSTALLATION_ID: 'invalid' },
        { MRNODE_DATABASE_CONTROL_READ_URL: base.MRNODE_DATABASE_CONTROL_READ_URL.replace('/control?', '/app?') },
        { MRNODE_DATABASE_CONTROL_READ_URL: base.MRNODE_DATABASE_CONTROL_READ_URL.replace('readonly:', 'web:') },
        { MRNODE_DATABASE_CONTROL_READ_URL: base.MRNODE_DATABASE_CONTROL_READ_URL.replace('sslaccept=strict', 'sslaccept=accept_invalid_certs') },
        { MRNODE_DATABASE_CONTROL_READ_URL: base.MRNODE_DATABASE_CONTROL_READ_URL + '&sslmode=prefer' },
    ])('fails closed with invalid configuration %o', change => {
        expect(parseInventoryConfig({ ...base, ...change })).toBeNull();
    });
    it('returns a generic status, without instantiating a connector when disabled', async () => {
        vi.stubEnv('MRNODE_DATABASE_BACKUP_UI_ENABLED', '0');
        try {
            expect(await readDatabaseBackupInventory()).toEqual({ status: 'unavailable' });
            expect(deps.constructor).not.toHaveBeenCalled();
        } finally { vi.unstubAllEnvs(); }
    });
});
