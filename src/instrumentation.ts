export async function register() {
    if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
    // Only for freshly started isolated recovery processes. This does not
    // stop older replicas, block HTTP writes, or attest provider shutdown.
    const { noteRecoveryWorkerState } = await import('./lib/admin-database-backup/runtime-proof-worker-state');
    if (process.env.MRNODE_RECOVERY_DISABLE_SCHEDULED_WORKERS === '1') {
        noteRecoveryWorkerState(true);
        return;
    }
    noteRecoveryWorkerState(false);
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
    const { startBackgroundSyncWorker } = await import('./lib/background-sync-worker');
    startBackgroundSyncWorker();
}
