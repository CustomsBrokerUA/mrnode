import 'server-only';

import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';

const POLL_MS = 5_000;
const LEASE_MS = 120_000;
const DEFAULT_RETRY_MS = 60_000;
const MAX_TEMPORARY_FAILURES = 4;
const DEFAULT_FAILURE_MESSAGE = 'Не вдалося завершити відновлення. Запустіть його повторно.';
const TEMPORARY_FAILURE_MESSAGE = 'Тимчасова помилка під час відновлення.';

type RestoreOutcome =
    | { outcome: 'restored' }
    | { outcome: 'retry' | 'defer'; message: string; retryAt: Date }
    | { outcome: 'failed'; message: string };

type RestoreJob = { id: string; companyId: string; deletionId: string; requestedBy: string; leaseId: string };
type ExecuteRestore = (job: RestoreJob) => Promise<RestoreOutcome>;

async function executeFromQueue(job: RestoreJob): Promise<RestoreOutcome> {
    const { executeQueuedDeclarationRestore } = await import('./declaration-restore-operation');
    return executeQueuedDeclarationRestore(job);
}

function due(now: Date): Prisma.DeclarationRestoreJobWhereInput {
    return { OR: [
        { status: 'queued', notBefore: { lte: now } },
        { status: 'running', OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    ] };
}

function nextTime(requested: Date, now: Date): Date {
    const candidate = requested.getTime();
    return new Date(Number.isFinite(candidate)
        ? Math.max(candidate, now.getTime() + POLL_MS)
        : now.getTime() + DEFAULT_RETRY_MS);
}

function safeMessage(message: string): string {
    return message.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 500) || DEFAULT_FAILURE_MESSAGE;
}

export async function runDeclarationRestoreTick(execute: ExecuteRestore = executeFromQueue): Promise<void> {
    const now = new Date();
    const candidate = await db.declarationRestoreJob.findFirst({
        where: due(now),
        orderBy: [{ notBefore: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, companyId: true, deletionId: true, requestedBy: true, attempts: true },
    });
    if (!candidate) return;

    const leaseId = randomUUID();
    const identity = { id: candidate.id, companyId: candidate.companyId };
    const claim = await db.declarationRestoreJob.updateMany({
        where: { ...identity, ...due(now) },
        data: { status: 'running', leaseId, leaseUntil: new Date(now.getTime() + LEASE_MS), finishedAt: null },
    });
    if (!claim.count) return;

    const leased = (instant: Date): Prisma.DeclarationRestoreJobWhereInput => ({
        ...identity, status: 'running', leaseId, leaseUntil: { gt: instant },
    });
    const heartbeat = setInterval(() => {
        const instant = new Date();
        void db.declarationRestoreJob.updateMany({
            where: leased(instant),
            data: { leaseUntil: new Date(instant.getTime() + LEASE_MS) },
        }).catch(() => {});
    }, LEASE_MS / 3);
    heartbeat.unref();

    try {
        let result: RestoreOutcome;
        try {
            result = await execute({
                ...identity, deletionId: candidate.deletionId, requestedBy: candidate.requestedBy, leaseId,
            });
        } catch {
            // Do not log credentials, upstream response details or archive payloads.
            result = {
                outcome: 'retry', message: TEMPORARY_FAILURE_MESSAGE,
                retryAt: new Date(Date.now() + DEFAULT_RETRY_MS),
            };
        }

        const finished = new Date();
        const clearLease = { leaseId: null, leaseUntil: null } as const;
        if (result.outcome === 'restored') {
            // The operation normally committed the receipt atomically with the declaration;
            // this guarded fallback cannot overwrite a receipt already committed by that operation.
            await db.declarationRestoreJob.updateMany({
                where: leased(finished),
                data: { ...clearLease, status: 'restored', lastError: null, finishedAt: finished },
            });
            return;
        }
        const message = safeMessage(result.message);
        if (result.outcome === 'defer') {
            await db.declarationRestoreJob.updateMany({
                where: leased(finished),
                data: { ...clearLease, status: 'queued', notBefore: nextTime(result.retryAt, finished), finishedAt: null },
            });
            return;
        }

        const attempts = candidate.attempts + 1;
        if (result.outcome === 'failed' || attempts >= MAX_TEMPORARY_FAILURES) {
            await db.declarationRestoreJob.updateMany({
                where: leased(finished),
                data: { ...clearLease, status: 'failed', attempts, lastError: message, finishedAt: finished },
            });
            return;
        }
        await db.declarationRestoreJob.updateMany({
            where: leased(finished),
            data: {
                ...clearLease, status: 'queued', attempts, lastError: message,
                notBefore: nextTime(result.retryAt, finished), finishedAt: null,
            },
        });
    } finally {
        clearInterval(heartbeat);
    }
}

type RestoreProcessState = {
    timer?: ReturnType<typeof setInterval>;
    running: boolean;
    lastWarningAt?: number;
};
const processGlobal = globalThis as typeof globalThis & { mrnodeDeclarationRestore?: RestoreProcessState };

export function startDeclarationRestoreWorker(): void {
    if (process.env.NODE_ENV === 'test' || processGlobal.mrnodeDeclarationRestore?.timer) return;
    const state = processGlobal.mrnodeDeclarationRestore ??= { running: false };
    async function run() {
        if (state.running) return;
        state.running = true;
        try {
            await runDeclarationRestoreTick();
        } catch {
            const now = Date.now();
            if (!state.lastWarningAt || now - state.lastWarningAt >= DEFAULT_RETRY_MS) {
                state.lastWarningAt = now;
                console.warn('[declaration-restore-worker] Queue unavailable; will retry.');
            }
        } finally {
            state.running = false;
        }
    }
    state.timer = setInterval(() => { void run(); }, POLL_MS);
    state.timer.unref();
    void run();
}
