// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ startRestore: vi.fn(), startMailProbe: vi.fn(), startBackground: vi.fn(), startAliasExpiry: vi.fn(), scope: vi.fn() }));
vi.mock('../invite-mail-probe-worker', () => ({ startInviteMailProbeWorker: mocks.startMailProbe }));
vi.mock('../declaration-restore-worker', () => ({ startDeclarationRestoreWorker: mocks.startRestore }));
vi.mock('../background-sync-worker', () => ({ startBackgroundSyncWorker: mocks.startBackground }));
vi.mock('../historical-alias-expiry', () => ({ startHistoricalAliasExpiryWorker: mocks.startAliasExpiry }));
vi.mock('../background-sync-config', () => ({ getBackgroundSyncCompanyWhere: mocks.scope }));

import { register } from '@/instrumentation';

beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    vi.stubEnv('MRNODE_INVITE_MONITOR_AUTO_HOURS', undefined);
});
afterEach(() => vi.unstubAllEnvs());

it('starts the explicit-request worker without a background Customs pilot allowlist', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    mocks.scope.mockReturnValue(undefined);
    await register();
    expect(mocks.startRestore).toHaveBeenCalledTimes(1);
    expect(mocks.startBackground).not.toHaveBeenCalled();
    expect(mocks.startAliasExpiry).toHaveBeenCalledTimes(1);
});

it('does not start the restore consumer under test, during build, or in the edge runtime', async () => {
    await register();
    expect(mocks.startRestore).not.toHaveBeenCalled();
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    await register();
    expect(mocks.startRestore).not.toHaveBeenCalled();
    vi.stubEnv('NEXT_PHASE', 'phase-production-server');
    vi.stubEnv('NEXT_RUNTIME', 'edge');
    await register();
    expect(mocks.startRestore).not.toHaveBeenCalled();
    expect(mocks.startAliasExpiry).not.toHaveBeenCalled();
});

it('starts the mail probe only when opted in on a running Node server', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    await register();
    expect(mocks.startMailProbe).not.toHaveBeenCalled();
    vi.stubEnv('MRNODE_INVITE_MONITOR_AUTO_HOURS', '2');
    await register();
    expect(mocks.startMailProbe).toHaveBeenCalledTimes(1);
    vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    await register();
    expect(mocks.startMailProbe).toHaveBeenCalledTimes(1);
});
