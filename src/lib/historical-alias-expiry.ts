import 'server-only';
import { db } from '@/lib/db';

// Find the one due control row before starting a write transaction. The SQL
// function rechecks eligibility after taking both lifecycle locks.
export async function closeDueHistoricalAliasPilot() {
    const [due] = await db.$queryRaw<{ companyId: string }[]>`
        SELECT p."companyId" FROM "HistoricalAliasPilotControl" p
        WHERE p.id = 'current' AND p."endReason" IS NULL AND (
            p."stoppedAt" IS NOT NULL OR p."expiresAt" <= CURRENT_TIMESTAMP OR NOT EXISTS (
                SELECT 1 FROM "UserCompany" m
                WHERE m."companyId" = p."companyId" AND m."userId" = p."ownerUserId"
                  AND m.role = 'OWNER' AND m."isActive"
            )
        )
    `;
    if (!due) return null;
    return db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
        const [{ pairs }] = await tx.$queryRaw<{ pairs: number | null }[]>`
            SELECT mrnode_close_historical_alias_pilot(${due.companyId}, false) AS pairs
        `;
        return pairs;
    }, { timeout: 7_000 });
}

type State = { timer?: ReturnType<typeof setInterval>; running?: boolean };
const processState = globalThis as typeof globalThis & { mrnodeHistoricalAliasExpiry?: State };

export function startHistoricalAliasExpiryWorker() {
    const state = processState.mrnodeHistoricalAliasExpiry ??= {};
    if (state.timer) return;
    const tick = () => {
        if (state.running) return;
        state.running = true;
        void closeDueHistoricalAliasPilot().catch(() => {
            // Leave the guard in force and retry on the next tick. No identifiers in logs.
            console.error('MRNode historical alias cleanup failed');
        }).finally(() => { state.running = false; });
    };
    state.timer = setInterval(tick, 60_000);
    state.timer.unref();
    tick();
}
