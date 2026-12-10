export async function register() {
    if (process.env.NEXT_RUNTIME !== 'nodejs' || process.env.NEXT_PHASE === 'phase-production-build') return;
    if (process.env.RENDER_EXTERNAL_URL === 'https://mrnode-google-pilot.onrender.com' &&
        process.env.MRNODE_GOOGLE_RECOVERY_E2E === '1') {
        const { db } = await import('./lib/db');
        const allowed = process.env.MRNODE_GOOGLE_PILOT_EMAIL?.trim().toLowerCase();
        if (allowed) void db.user.findUnique({
            where: { email: allowed },
            select: { role: true, passwordHash: true, googleIdentity: { select: { canRecoverByEmail: true } } },
        }).then(async u => {
            if (process.env.MRNODE_GOOGLE_RECOVERY_E2E_SIGNIN_OFF === '1' &&
                u && u.role !== 'ADMIN' && !u.passwordHash && u.googleIdentity && !u.googleIdentity.canRecoverByEmail) {
                const result = await db.googleIdentity.updateMany({
                    where: { canRecoverByEmail: false, user: { email: allowed, role: { not: 'ADMIN' }, passwordHash: null } },
                    data: { canRecoverByEmail: true },
                });
                console.info("[google-stage] recovery-fixture", result.count === 1 ? "prepared" : "not-updated");
            }
            console.info("[google-stage] fixture",
                !u ? "absent" : u.role === "ADMIN" ? "administrator" : !u.googleIdentity ? "not-linked" :
                    u.passwordHash ? "linked-with-password" : u.googleIdentity.canRecoverByEmail ? "linked-recoverable" : "linked-without-password");
        }).catch(() => console.warn("[google-stage] fixture unavailable"));
    }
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
    const { getBackgroundSyncCompanyWhere } = await import('./lib/background-sync-config');
    if (!getBackgroundSyncCompanyWhere()) return;
    const { startBackgroundSyncWorker } = await import('./lib/background-sync-worker');
    startBackgroundSyncWorker();
}
