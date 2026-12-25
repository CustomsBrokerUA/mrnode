export async function register() {
    if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
    // This worker only consumes jobs explicitly queued by an authorized user.
    // It does not depend on the separate pilot for automatic Customs synchronization.
    if (process.env.NODE_ENV !== 'test') {
        const { startDeclarationRestoreWorker } = await import('./lib/declaration-restore-worker');
        startDeclarationRestoreWorker();
        if (process.env.MRNODE_INVITE_MONITOR_AUTO_HOURS) {
            const { startInviteMailProbeWorker } = await import('./lib/invite-mail-probe-worker');
            startInviteMailProbeWorker();
        }
    }
    if (process.env.NODE_ENV === 'production') {
        const { startHistoricalAliasExpiryWorker } = await import('./lib/historical-alias-expiry');
        startHistoricalAliasExpiryWorker();
    }
    const { getBackgroundSyncCompanyWhere } = await import('./lib/background-sync-config');
    if (!getBackgroundSyncCompanyWhere()) return;
    const { isOnlineOnlyBackgroundSync } = await import('./lib/background-sync-mode');
    if (isOnlineOnlyBackgroundSync()) return;
    const { startBackgroundSyncWorker } = await import('./lib/background-sync-worker');
    startBackgroundSyncWorker();
}
