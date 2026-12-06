export async function register() {
    if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
    const { getBackgroundSyncPilotCompanyWhere } = await import('./lib/background-sync-config');
    if (!getBackgroundSyncPilotCompanyWhere()) return;
    const { startBackgroundSyncWorker } = await import('./lib/background-sync-worker');
    startBackgroundSyncWorker();
}
