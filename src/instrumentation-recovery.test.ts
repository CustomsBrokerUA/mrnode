// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const workers = vi.hoisted(() => ({
    restore: vi.fn(),
    invite: vi.fn(),
    alias: vi.fn(),
    sync: vi.fn(),
    syncScope: vi.fn(() => ({})),
}));
vi.mock('./lib/declaration-restore-worker', () => ({ startDeclarationRestoreWorker: workers.restore }));
vi.mock('./lib/invite-mail-probe-worker', () => ({ startInviteMailProbeWorker: workers.invite }));
vi.mock('./lib/historical-alias-expiry', () => ({ startHistoricalAliasExpiryWorker: workers.alias }));
vi.mock('./lib/background-sync-worker', () => ({ startBackgroundSyncWorker: workers.sync }));
vi.mock('./lib/background-sync-config', () => ({ getBackgroundSyncCompanyWhere: workers.syncScope }));
import { register } from './instrumentation';

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MRNODE_INVITE_MONITOR_AUTO_HOURS', '1');
    vi.stubEnv('MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS', undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('worker startup during isolated recovery', () => {
    it('admits none of the four worker types on a freshly started recovery instance', async () => {
        vi.stubEnv('MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS', '1');
        await register();
        for (const mock of Object.values(workers)) expect(mock).not.toHaveBeenCalled();
    });

    it('keeps normal startup unchanged outside recovery', async () => {
        await register();
        for (const mock of Object.values(workers)) expect(mock).toHaveBeenCalledTimes(1);
    });

    it('does not start workers in build and edge contexts', async () => {
        vi.stubEnv('NEXT_PHASE', 'phase-production-build');
        await register();
        vi.stubEnv('NEXT_PHASE', undefined);
        vi.stubEnv('NEXT_RUNTIME', 'edge');
        await register();
        for (const mock of Object.values(workers)) expect(mock).not.toHaveBeenCalled();
    });
});
