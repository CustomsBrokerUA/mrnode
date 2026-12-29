import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { lockDeclarationChanges, normalizeCustomsRefs } from '@/lib/deleted-declarations';
import {
    isBackgroundSyncAttemptKind, isBackgroundSyncAttemptResult, safeBackgroundSyncEvidence,
    type BackgroundSyncOrigin,
    type BackgroundSyncAttemptKind, type BackgroundSyncAttemptResult,
} from './background-sync-diagnostics';
import { getBackgroundSyncCompanyWhere } from './background-sync-config';
import { isOnlineOnlyBackgroundSync } from './background-sync-mode';
import { getRecentNoticeDays } from './new-declaration-notices';
import { readManualDetailProof } from './manual-background-detail';
import { countUnverifiedDays, getBackgroundSyncRecheckState, rememberBackgroundSyncListKind, selectBackgroundSyncList } from './background-sync-planner';
import {
    BACKGROUND_SYNC_POLL_INTERVAL_MS, BACKGROUND_SYNC_PRESENCE_TTL_MS,
    getBackgroundSyncHistoryFloor, getBackgroundSyncRetryDecision,
    getBackgroundSyncToday, isBackgroundSyncOnline,
} from './background-sync-policy';

const GATE = 'customs';
const TICK_MS = 5_000;
const LEASE_MS = 90_000;
const COOLDOWN_MS = 6 * 60 * 60_000;
const MINUTE_MS = 60_000;
const ACTIVITY_DISPLAY_LIMIT = 12;
const ACTIVITY_RETENTION_LIMIT = 100;
type Failure = { status?: number; code: string; retryAfter?: string | number; origin?: BackgroundSyncOrigin };

function credentialVersion(token: string): string {
    return createHash('sha256').update(token).digest('hex');
}

async function isBackgroundSyncCompanyEnabled(companyId: string) {
    const scope = getBackgroundSyncCompanyWhere();
    if (!scope) return false;
    const company = await db.company.findFirst({ where: { ...scope, id: companyId }, select: { id: true } });
    return !!company && !!getBackgroundSyncCompanyWhere();
}

export async function recordBackgroundSyncPresence(companyId: string, token: string, now = new Date()) {
    if (!await isBackgroundSyncCompanyEnabled(companyId)) return;
    const version = credentialVersion(token);
    await db.backgroundSyncState.createMany({
        data: [{ companyId, credentialVersion: version, lastSeenAt: now, nextRunAt: now }],
        skipDuplicates: true,
    });
    // Wake a sleeping planner on the offline-to-online transition only. This
    // moves the evaluation, not the per-company list budget, the global gate
    // (including Retry-After), or the individual day/detail retry times.
    await db.backgroundSyncState.updateMany({
        where: {
            companyId, credentialVersion: version, blockedReason: null, pausedAt: null,
            // A returning visitor on a sleeping host may still have a legacy
            // 30-minute presence stamp. Re-evaluate after a minute of silence,
            // without altering the independent provider budgets.
            lastSeenAt: { lte: new Date(now.getTime() - (isOnlineOnlyBackgroundSync() ? MINUTE_MS : BACKGROUND_SYNC_PRESENCE_TTL_MS)) },
            nextRunAt: { gt: now },
        },
        data: { lastSeenAt: now, nextRunAt: now },
    });
    // Competing dashboard tabs cannot rewind presence.
    await db.backgroundSyncState.updateMany({ where: { companyId, lastSeenAt: { lt: now } }, data: { lastSeenAt: now } });
    const reset = await db.backgroundSyncState.updateMany({
        where: { companyId, credentialVersion: { not: version } },
        data: {
            credentialVersion: version, blockedReason: null, nextRunAt: now,
            lastAttemptAt: null, lastAttemptKind: null, lastAttemptResult: null,
            lastAttemptOrigin: null, lastAttemptHttpStatus: null,
        },
    });
    if (!reset.count) {
        await db.backgroundSyncState.updateMany({
            where: { companyId, blockedReason: null, pausedAt: null, nextRunAt: null },
            data: { nextRunAt: now },
        });
    }
}

export async function getBackgroundSyncStatus(companyId: string, now = new Date()) {
    if (!await isBackgroundSyncCompanyEnabled(companyId)) return { enabled: false };
    const floor = getBackgroundSyncHistoryFloor(now);
    const today = getBackgroundSyncToday(now);
    const [state, detailCounts, gate, activity] = await Promise.all([
        db.backgroundSyncState.findUnique({
            where: { companyId },
            select: {
                lastCompletedAt: true, lastRecentAt: true, lastSeenAt: true, nextRunAt: true, blockedReason: true, pausedAt: true,
                lastAttemptAt: true, lastAttemptKind: true, lastAttemptResult: true,
                days: { where: { day: { gte: floor, lte: today } }, select: { day: true, closed: true, verifiedAt: true, retryAt: true } },
            },
        }),
        db.backgroundSyncDetail.groupBy({
            by: ['attempts'],
            where: { companyId, priorityDay: { gte: floor } },
            _count: { _all: true },
        }),
        db.backgroundSyncGate.findUnique({ where: { id: GATE }, select: { activeCompanyId: true, leaseUntil: true, nextRequestAt: true } }),
        db.backgroundSyncActivity.findMany({
            where: { companyId },
            orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
            take: ACTIVITY_DISPLAY_LIMIT,
            select: { fromDay: true, toDay: true, checkedAt: true, received: true, added: true, updated: true, skippedDeleted: true },
        }),
    ]);
    const details = detailCounts.reduce((total, counts) => total + counts._count._all, 0);
    const failedDetails = detailCounts.reduce((total, counts) => total + (counts.attempts > 0 ? counts._count._all : 0), 0);
    const lastSuccessfulCheckAt = activity[0]?.checkedAt ?? null;
    // Expose only the shared budget timestamp, never the identity of another company's active lease.
    const globalNextRequestAt = gate?.nextRequestAt && gate.nextRequestAt > now ? gate.nextRequestAt : null;
    if (!state) return { enabled: true, status: 'idle', activity, lastSuccessfulCheckAt, failedDetails, globalNextRequestAt };
    const pendingDays = countUnverifiedDays(now, state.days);
    const recheck = getBackgroundSyncRecheckState(now, state.days);
    const active = gate?.activeCompanyId === companyId && !!gate?.leaseUntil && gate.leaseUntil > now;
    const freshnessDue = isBackgroundSyncOnline(state.lastSeenAt, now) &&
        (!state.lastRecentAt || now.getTime() - state.lastRecentAt.getTime() >= 2 * BACKGROUND_SYNC_POLL_INTERVAL_MS);
    const hasWork = pendingDays > 0 || details > 0 || freshnessDue ||
        recheck.retryingDays > 0 || (!!recheck.nextAt && recheck.nextAt <= now);
    const onlineOnly = isOnlineOnlyBackgroundSync();
    const status = state.pausedAt ? 'paused' : state.blockedReason ? 'blocked'
        : active ? 'syncing'
        : hasWork ? (!onlineOnly && state.nextRunAt && state.nextRunAt <= now && (!gate?.nextRequestAt || gate.nextRequestAt <= now) ? 'syncing' : 'waiting')
        : 'up-to-date';
    const lastAttempt = state.lastAttemptAt && isBackgroundSyncAttemptKind(state.lastAttemptKind)
        && isBackgroundSyncAttemptResult(state.lastAttemptResult)
        ? { at: state.lastAttemptAt, kind: state.lastAttemptKind, result: state.lastAttemptResult }
        : null;
    const scheduledAt = status === 'waiting' && state.nextRunAt && Math.max(
        state.nextRunAt.getTime(), gate?.nextRequestAt?.getTime() ?? 0,
    );
    return {
        enabled: true, status, lastAttempt, globalNextRequestAt,
        nextCheckNotBefore: scheduledAt && scheduledAt > now.getTime() ? new Date(scheduledAt) : null,
        lastCompletedAt: state.lastCompletedAt, lastSuccessfulCheckAt,
        pendingDays, pendingDetails: details, failedDetails, refreshRetryDays: recheck.retryingDays, activity,
    };
}

async function appendListActivity(
    tx: Prisma.TransactionClient,
    companyId: string,
    fromDay: string,
    toDay: string,
    checkedAt: Date,
    counts: { received: number; added: number; updated: number; skippedDeleted: number },
) {
    const { received, added, updated, skippedDeleted } = counts;
    await tx.backgroundSyncActivity.create({
        data: { companyId, fromDay, toDay, checkedAt, received, added, updated, skippedDeleted },
    });
    // Trim only this company's journal. The ordering matches the response, including tie breaks.
    const oldestKept = await tx.backgroundSyncActivity.findFirst({
        where: { companyId },
        orderBy: [{ checkedAt: 'desc' }, { id: 'desc' }],
        skip: ACTIVITY_RETENTION_LIMIT - 1,
        select: { checkedAt: true, id: true },
    });
    if (oldestKept) {
        await tx.backgroundSyncActivity.deleteMany({
            where: { companyId, OR: [
                { checkedAt: { lt: oldestKept.checkedAt } },
                { checkedAt: oldestKept.checkedAt, id: { lt: oldestKept.id } },
            ] },
        });
    }
}

async function enqueueListDetails(
    tx: Prisma.TransactionClient,
    companyId: string,
    sourceGuids: string[],
    priorityDay: string,
    retryAt: Date,
) {
    const included = [...new Set(sourceGuids)];
    for (let offset = 0; offset < included.length; offset += 500) {
        const guids = included.slice(offset, offset + 500);
        const live = await tx.declaration.findMany({
            where: { companyId, customsId: { in: guids } },
            select: { customsId: true, mrn: true },
        });
        if (!live.length) continue;
        const normalized = live.map((row) => ({ originalGuid: row.customsId, ...normalizeCustomsRefs(row) }));
        const normalizedGuids = [...new Set(normalized.flatMap(({ customsId }) => customsId ? [customsId] : []))];
        const mrns = [...new Set(normalized.flatMap(({ mrn }) => mrn ? [mrn] : []))];
        const excluded = await tx.deletedDeclaration.findMany({
            where: { companyId, OR: [{ customsId: { in: normalizedGuids } }, ...(mrns.length ? [{ mrn: { in: mrns } }] : [])] },
            select: { customsId: true, mrn: true },
        });
        const deletedGuids = new Set(excluded.map(({ customsId }) => customsId));
        const deletedMrns = new Set(excluded.map(({ mrn }) => mrn));
        const eligible = normalized.flatMap(({ originalGuid, customsId, mrn }) =>
            originalGuid && customsId && !deletedGuids.has(customsId) && (!mrn || !deletedMrns.has(mrn)) ? [originalGuid] : [],
        );
        if (eligible.length) {
            // Customs list is independent provenance. Preserve existing attempt/Retry-After
            // while allowing automatic work even if the original requester loses access.
            await tx.backgroundSyncDetail.updateMany({ where: { companyId, guid: { in: eligible }, requestedBy: { not: null } },
                data: { requestedBy: null, requestedAt: null } });
            await tx.backgroundSyncDetail.createMany({
                data: [...new Set(eligible)].map((guid) => ({ companyId, guid, priorityDay, retryAt })),
                skipDuplicates: true,
            });
        }
    }
}

function classify(failure: Failure, attempt: number, now: Date) {
    const result = getBackgroundSyncRetryDecision({ failure, attempt, now });
    if (!result.retry && (result.reason === 'auth-denied' || ['TOKEN_MISSING', 'AUTH', 'ACCESS_DENIED'].includes(failure.code))) {
        return { blocked: true, retryAt: null, gateUntil: null, diagnostic: (failure.status === 401 || failure.status === 403 ? 'auth-denied'
            : ['TOKEN_MISSING', 'AUTH'].includes(failure.code) ? 'credential' : 'unknown') as BackgroundSyncAttemptResult };
    }
    // A finite retry burst followed by slow reconciliation, not a tight loop on bad/malformed responses.
    // Evaluate the first attempt as well, so Retry-After is honored even after the burst is exhausted.
    const first = getBackgroundSyncRetryDecision({ failure, attempt: 1, now });
    const retryAt = result.retry ? result.retryAt : new Date(Math.max(
        now.getTime() + COOLDOWN_MS, first.retry ? first.retryAt.getTime() : 0,
    ));
    return {
        blocked: false, retryAt, gateUntil: first.retry && first.reason === 'rate-limit' ? retryAt : null,
        diagnostic: first.retry && first.reason === 'rate-limit' && failure.origin === 'http' && failure.status === 400
            && failure.code === 'RATE_LIMIT' ? 'rate-limit-provider-400' as const
            : first.retry ? first.reason : failure.code === 'INVALID_RESPONSE' ? 'invalid-response' as const
            : failure.origin === 'http' && failure.status === 400 && failure.code === 'INITIATOR_NOT_REGISTERED'
                ? 'initiator-not-registered' as const
            : failure.origin === 'http' && failure.status === 400 && failure.code === 'REQUEST_MESSAGEBODY_FORMAT'
                ? 'request-messagebody-format' as const
            : failure.origin === 'http' && failure.status === 400 && failure.code === 'REQUEST_TYPE_UNSUPPORTED'
                ? 'request-type-unsupported' as const
            : failure.origin === 'http' && failure.code === 'REQUEST_FORMAT' ? 'request-format' as const
            : failure.origin === 'http' ? 'request-rejected' as const : 'unknown' as const,
    };
}

function attemptData(kind: BackgroundSyncAttemptKind, result: BackgroundSyncAttemptResult, at: Date, failure?: Failure) {
    const { origin, httpStatus } = safeBackgroundSyncEvidence(failure);
    return { lastAttemptKind: kind, lastAttemptResult: result, lastAttemptAt: at,
        lastAttemptOrigin: origin, lastAttemptHttpStatus: httpStatus };
}

// Only the authenticated, exact-company POST can supply this permit. Never
// use a persisted lastSeenAt as authority to run work after a restart.
type OnlineSyncPermit = { companyId: string; stillAuthorized: () => Promise<boolean> };

export async function runBackgroundSyncTick(online?: OnlineSyncPermit) {
    if (isOnlineOnlyBackgroundSync() !== !!online) return;
    if (online && !await online.stillAuthorized()) return;
    const started = new Date();
    const scope = getBackgroundSyncCompanyWhere(started);
    if (!scope) return;
    const state = await db.backgroundSyncState.findFirst({
        where: { company: scope, ...(online ? { companyId: online.companyId } : {}), nextRunAt: { lte: started }, blockedReason: null, pausedAt: null },
        orderBy: [{ nextRunAt: 'asc' }, { companyId: 'asc' }],
        select: { companyId: true },
    });
    if (!state || !getBackgroundSyncCompanyWhere()) return;
    const companyId = state.companyId;
    const leaseId = randomUUID();
    await db.backgroundSyncGate.createMany({ data: [{ id: GATE }], skipDuplicates: true });
    if (!getBackgroundSyncCompanyWhere()) return;
    const claim = await db.$transaction(async (tx) => {
        // Serialize the start of a tick with pause/resume. Work already claimed
        // may finish, including its checkpoints and Customs request budget.
        await lockDeclarationChanges(tx, companyId);
        const now = new Date();
        const currentScope = getBackgroundSyncCompanyWhere(now);
        if (!currentScope || !await tx.backgroundSyncState.findFirst({
            where: { companyId, company: currentScope, nextRunAt: { lte: now }, blockedReason: null, pausedAt: null },
            select: { companyId: true },
        })) return { count: 0 };
        return tx.backgroundSyncGate.updateMany({
            where: { id: GATE, AND: [
                { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
                { OR: [{ nextRequestAt: null }, { nextRequestAt: { lte: now } }] },
            ] },
            data: { leaseId, leaseUntil: new Date(now.getTime() + LEASE_MS), activeCompanyId: companyId },
        });
    }, { isolationLevel: 'ReadCommitted' });
    if (!claim.count) return;
    const timer = setInterval(() => {
        const now = new Date();
        void db.backgroundSyncGate.updateMany({
            where: { id: GATE, leaseId, leaseUntil: { gt: now } },
            data: { leaseUntil: new Date(now.getTime() + LEASE_MS) },
        }).catch(() => {});
    }, LEASE_MS / 3);
    timer.unref();

    try {
        const activeScope = getBackgroundSyncCompanyWhere();
        if (!activeScope || (online && !await online.stillAuthorized())) return;
        const run = await db.backgroundSyncState.findFirst({
            where: { companyId, company: activeScope },
            include: { company: { select: { customsToken: true, syncSettings: true } } },
        }).catch(() => null);
        if (!run || run.blockedReason || !run.nextRunAt || run.nextRunAt > started) return;
        async function checkpoint<T>(
            write: (tx: Prisma.TransactionClient) => Promise<T>,
            gateUntil?: Date | null,
            withDeclarationLock = false,
        ) {
            return db.$transaction(async (tx) => {
                if (withDeclarationLock) await lockDeclarationChanges(tx, companyId);
                const now = new Date();
                const lock = await tx.backgroundSyncGate.updateMany({
                    where: { id: GATE, leaseId, leaseUntil: { gt: now } },
                    data: { leaseUntil: new Date(now.getTime() + LEASE_MS), ...(gateUntil ? { nextRequestAt: gateUntil } : {}) },
                });
                if (!lock.count) return;
                // Keep the request budget global, but only commit checkpoints
                // for a still-eligible company and the same credential version.
                const currentScope = getBackgroundSyncCompanyWhere(now);
                if (!currentScope) return;
                const current = await tx.backgroundSyncState.updateMany({
                    where: { companyId, company: currentScope, credentialVersion: run!.credentialVersion },
                    data: { nextRunAt: now },
                });
                if (!current.count) return;
                return write(tx);
            }, { isolationLevel: 'ReadCommitted' });
        }
        if (!run.company.customsToken || credentialVersion(run.company.customsToken) !== run.credentialVersion) {
            await checkpoint((tx) => tx.backgroundSyncState.update({
                where: { companyId }, data: { nextRunAt: null, blockedReason: 'TOKEN_OR_COMPANY' },
            }));
            return;
        }
        // A legacy/manual task that is still reporting progress gets priority during the transition.
        const manual = await db.syncJob.findFirst({
            where: { companyId, status: 'processing', updatedAt: { gte: new Date(started.getTime() - 10 * MINUTE_MS) } },
            select: { id: true },
        });
        if (manual) {
            await checkpoint((tx) => tx.backgroundSyncState.update({
                where: { companyId }, data: { nextRunAt: new Date(started.getTime() + MINUTE_MS) },
            }));
            return;
        }

        const settings = run.company.syncSettings;
        const rawDelay = settings && typeof settings === 'object' && !Array.isArray(settings)
            ? Number(settings.requestDelay) : NaN;
        const delayMs = (Number.isFinite(rawDelay) ? Math.min(10, Math.max(1, Math.floor(rawDelay))) : 1) * 1000;
        const requestGate = (now: Date, provider?: Date | null) =>
            new Date(Math.max(now.getTime() + delayMs, provider?.getTime() ?? 0));
        const floor = getBackgroundSyncHistoryFloor(started);
        const today = getBackgroundSyncToday(started);
        const [days, nextDetail] = await Promise.all([
            db.backgroundSyncDay.findMany({ where: { companyId, day: { gte: floor, lte: today } } }),
            db.backgroundSyncDetail.findFirst({
                where: { companyId, retryAt: { lte: started }, priorityDay: { gte: floor } },
                orderBy: [{ requestedAt: { sort: 'desc', nulls: 'last' } }, { priorityDay: 'desc' }, { retryAt: 'asc' }],
            }),
        ]);
        const list = selectBackgroundSyncList({ now: started, lastSeenAt: run.lastSeenAt, lastRecentAt: run.lastRecentAt,
            lastListKind: run.lastListKind, checkpoints: days });
        const nextListAt = run.nextListAt ?? started;

        if (list && nextListAt <= started) {
            if (online && !await online.stillAuthorized()) return;
            // Persist the per-company request budget before contacting Customs; restart must not reset it.
            const budget = await checkpoint((tx) => tx.backgroundSyncState.update({
                where: { companyId }, data: {
                    nextListAt: new Date(started.getTime() + BACKGROUND_SYNC_POLL_INTERVAL_MS),
                    lastListKind: rememberBackgroundSyncListKind(list.kind, run.lastListKind),
                },
            }));
            if (!budget) return;
            const dateTo = list.days[0];
            const dateFrom = list.days[list.days.length - 1];
            const { loadBackgroundSyncList } = await import('./background-sync-customs');
            if (!await isBackgroundSyncCompanyEnabled(companyId)) return;
            const noticeDays = getRecentNoticeDays(list.kind, today, run.lastRecentAt, days);
            const result = online
                ? await loadBackgroundSyncList(companyId, dateFrom, dateTo, noticeDays, online.stillAuthorized)
                : await loadBackgroundSyncList(companyId, dateFrom, dateTo, noticeDays);
            if (!result.ok && result.failure.code === 'ONLINE_INACTIVE') return;
            const finished = new Date();
            if (result.ok) {
                await checkpoint(async (tx) => {
                    for (const day of list.days) {
                        const saved = { verifiedAt: finished, closed: day < today, retryAt: null, attempts: 0 };
                        await tx.backgroundSyncDay.upsert({
                            where: { companyId_day: { companyId, day } }, create: { companyId, day, ...saved }, update: saved,
                        });
                    }
                    // A delete may have committed since the adapter returned these GUIDs.
                    // The company lock makes queue verification atomic with deletes/restores.
                    await enqueueListDetails(tx, companyId, result.guids, dateTo, finished);
                    await appendListActivity(tx, companyId, dateFrom, dateTo, finished, result.counts);
                    await tx.backgroundSyncState.update({ where: { companyId }, data: {
                        ...attemptData('list', 'ok', finished), lastCompletedAt: finished, ...(dateTo === today ? { lastRecentAt: finished } : {}),
                    } });
                }, requestGate(finished), result.guids.length > 0);
            } else {
                const attempts = Math.max(0, ...days.filter((row) => list.days.includes(row.day)).map((row) => row.attempts)) + 1;
                const failure = classify(result.failure, attempts, finished);
                await checkpoint(async (tx) => {
                    for (const day of list.days) {
                        const saved = { retryAt: failure.retryAt, attempts };
                        await tx.backgroundSyncDay.upsert({
                            where: { companyId_day: { companyId, day } }, create: { companyId, day, ...saved }, update: saved,
                        });
                    }
                    await tx.backgroundSyncState.update({ where: { companyId }, data: {
                        ...attemptData('list', failure.diagnostic, finished, result.failure),
                        ...(failure.blocked ? { blockedReason: 'CUSTOMS_ACCESS', nextRunAt: null } : {}),
                    } });
                }, requestGate(finished, failure.gateUntil));
            }
            return;
        }
        if (nextDetail) {
            if (online && !await online.stillAuthorized()) return;
            const { loadBackgroundSyncDetail } = await import('./background-sync-customs');
            if (!await isBackgroundSyncCompanyEnabled(companyId)) return;
            const requestedBy = nextDetail.requestedBy;
            const proof = requestedBy ? await readManualDetailProof(companyId, requestedBy, nextDetail.requestedAt, new Date()) : null;
            if (requestedBy && !proof) {
                await checkpoint(tx => tx.backgroundSyncDetail.deleteMany({where:{companyId,guid:nextDetail.guid,requestedBy}}));
                return;
            }
            const result = online
                ? await loadBackgroundSyncDetail(companyId, nextDetail.guid, proof ?? undefined, online.stillAuthorized)
                : proof
                ? await loadBackgroundSyncDetail(companyId, nextDetail.guid, proof)
                : await loadBackgroundSyncDetail(companyId, nextDetail.guid);
            if (!result.ok && result.failure.code === 'ONLINE_INACTIVE') return;
            const finished = new Date();
            if (result.ok) {
                await checkpoint(async (tx) => {
                    await tx.backgroundSyncDetail.deleteMany({ where: { companyId, guid: nextDetail.guid } });
                    if (result.outcome === 'stored') {
                        await tx.backgroundSyncState.update({ where: { companyId }, data: {
                            lastCompletedAt: finished,
                            ...attemptData('detail', 'ok', finished),
                        } });
                    }
                }, requestGate(finished));
            } else {
                const attempts = nextDetail.attempts + 1;
                const failure = classify(result.failure, attempts, finished);
                await checkpoint(async (tx) => {
                    await tx.backgroundSyncDetail.update({
                        where: { companyId_guid: { companyId, guid: nextDetail.guid } },
                        data: { attempts, ...(failure.retryAt ? { retryAt: failure.retryAt } : {}) },
                    });
                    await tx.backgroundSyncState.update({ where: { companyId }, data: {
                        ...attemptData('detail', failure.diagnostic, finished, result.failure),
                        ...(failure.blocked ? { blockedReason: 'CUSTOMS_ACCESS', nextRunAt: null } : {}),
                    } });
                }, requestGate(finished, failure.gateUntil));
            }
            return;
        }

        // No request is eligible now. Wake at the first deferred checkpoint or future online poll.
        const deferredDetail = await db.backgroundSyncDetail.findFirst({
            where: { companyId, priorityDay: { gte: floor }, retryAt: { gt: started } }, orderBy: { retryAt: 'asc' },
        });
        const nextRecheck = getBackgroundSyncRecheckState(started, days).nextAt;
        const wasOnline = isBackgroundSyncOnline(run.lastSeenAt, started);
        const todayRetryAt = days.find(row => row.day === today)?.retryAt?.getTime() ?? 0;
        const times = [
            ...(list ? [nextListAt.getTime()] : []),
            ...(nextRecheck && nextRecheck > started ? [Math.max(nextRecheck.getTime(), nextListAt.getTime())] : []),
            ...days.filter((row) => row.retryAt && row.retryAt > started).map((row) => row.retryAt!.getTime()),
            ...(deferredDetail ? [deferredDetail.retryAt.getTime()] : []),
            ...(wasOnline ? [
                Math.max(nextListAt.getTime(), todayRetryAt,
                    (run.lastRecentAt?.getTime() ?? started.getTime()) + BACKGROUND_SYNC_POLL_INTERVAL_MS),
            ] : []),
        ];
        await checkpoint((tx) => tx.backgroundSyncState.updateMany({
            // If a tab returned while the offline plan was being computed,
            // leave checkpoint's immediate wake intact and plan again.
            where: {
                companyId,
                ...(!wasOnline ? { lastSeenAt: { lte: new Date(started.getTime() - BACKGROUND_SYNC_PRESENCE_TTL_MS) } } : {}),
            },
            data: { nextRunAt: times.length ? new Date(Math.max(started.getTime() + TICK_MS, Math.min(...times))) : null },
        }));
    } finally {
        clearInterval(timer);
        await db.backgroundSyncGate.updateMany({
            where: { id: GATE, leaseId }, data: { leaseId: null, leaseUntil: null, activeCompanyId: null },
        });
    }
}

type ProcessState = { timer?: ReturnType<typeof setInterval>; running?: boolean };
const processState = globalThis as typeof globalThis & { mrnodeBackgroundSync?: ProcessState };
export function startBackgroundSyncWorker() {
    if (isOnlineOnlyBackgroundSync() || !getBackgroundSyncCompanyWhere()) return;
    const state = processState.mrnodeBackgroundSync ??= {};
    if (state.timer) return;
    const run = () => {
        if (state.running) return;
        state.running = true;
        void runBackgroundSyncTick().catch(() => {
            // Do not print raw Customs responses, credentials, or declaration identifiers.
            console.error('MRNode background sync tick failed');
        }).finally(() => { state.running = false; });
    };
    state.timer = setInterval(run, TICK_MS);
    state.timer.unref();
    run();
}
