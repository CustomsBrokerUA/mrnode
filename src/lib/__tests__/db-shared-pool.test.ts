// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { construct } = vi.hoisted(() => ({ construct: vi.fn() }));
vi.mock('@prisma/client', () => ({ PrismaClient: class { constructor(options: unknown) { construct(options); } } }));
const url = 'postgresql://synthetic:fake@localhost:5432/mrnode_synthetic?connection_limit=2';
describe('opt-in constrained-host database connection pool', () => {
    beforeEach(() => {
        vi.resetModules(); construct.mockClear(); globalThis.prisma = undefined;
        globalThis.mrnodeSharedPrisma = undefined;
        vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('DATABASE_URL', url);
        vi.stubEnv('MRNODE_DATABASE_SHARED_POOL', '1');
    });
    afterEach(() => { globalThis.prisma = undefined; globalThis.mrnodeSharedPrisma = undefined; vi.unstubAllEnvs(); });
    it('uses one client even across independent production module loads', async () => {
        const first = (await import('../db')).db;
        vi.resetModules();
        expect((await import('../db')).db).toBe(first);
        expect(construct).toHaveBeenCalledExactlyOnceWith({datasources:{db:{url}}});
    });
    it('rejects another database URL while the process has a pool', async () => {
        await import('../db');
        vi.resetModules();
        vi.stubEnv('DATABASE_URL', url.replace('mrnode_synthetic','wrong_db'));
        await expect(import('../db')).rejects.toThrow('restart required');
        expect(construct).toHaveBeenCalledTimes(1);
    });
    it.each(['', '?connection_limit=4','?connection_limit=2&connection_limit=2'])('rejects unbounded configuration %s', async suffix => {
        vi.stubEnv('DATABASE_URL', url.split('?')[0] + suffix);
        await expect(import('../db')).rejects.toThrow('connection_limit=2');
        expect(construct).not.toHaveBeenCalled();
    });
    it('fails closed with a generic error for a malformed connection URL', async () => {
        vi.stubEnv('DATABASE_URL', 'not-a-postgres-url-synthetic');
        await expect(import('../db')).rejects.toThrow(/^Shared database requires a valid PostgreSQL URL$/);
        expect(construct).not.toHaveBeenCalled();
    });
    it('leaves default production behavior unchanged', async () => {
        vi.stubEnv('MRNODE_DATABASE_SHARED_POOL', undefined);
        const first = (await import('../db')).db;
        vi.resetModules();
        expect((await import('../db')).db).not.toBe(first);
        expect(construct).toHaveBeenCalledTimes(2);
    });
});
