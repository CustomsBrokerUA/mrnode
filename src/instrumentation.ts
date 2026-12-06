export async function register() {
    if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build' ||
        process.env.MRNODE_BACKGROUND_SYNC_ENABLED !== '1') return;
    const { startBackgroundSyncWorker } = await import('./lib/background-sync-worker');
    startBackgroundSyncWorker();
}
