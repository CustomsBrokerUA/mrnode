import 'server-only';
import { db } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { decideInviteMailHealth } from '../../scripts/lib/invite-mail-health.mjs';

export const MAIL_HEALTH_KEY = 'invite-mail';
export const MAILBOX_OUTCOMES = ['inbox', 'spam', 'missing', 'unavailable'] as const;
type MailboxOutcome = typeof MAILBOX_OUTCOMES[number];

export function readMailHealth() {
    return db.inviteMailHealth.findUnique({ where: { id: MAIL_HEALTH_KEY } });
}

async function transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
        try {
            return await db.$transaction(run, { isolationLevel: 'Serializable' });
        } catch (error) {
            if (tries >= 2 || !(error instanceof Prisma.PrismaClientKnownRequestError) ||
                !['P2034', 'P2002'].includes(error.code)) throw error;
        }
    }
}

function previousState(row: Awaited<ReturnType<typeof readMailHealth>>) {
    return row ? { observed: row.observedAt.getTime(), status: row.status, incident: row.incident } : {};
}

export async function recordProbeSubmission(started: Date, observed: Date, result: {
    accepted?: true; subject?: string; kind?: 'unavailable' | 'provider-failure';
}) {
    return transaction(async tx => {
        const row = await tx.inviteMailHealth.findUnique({ where: { id: MAIL_HEALTH_KEY } });
        if (row?.probeStartedAt && row.probeStartedAt > started) return;
        if (result.accepted && result.subject && row?.subject === result.subject && row.probeAcceptedAt) return;
        const probe = result.accepted
            ? { submission: 'accepted', acceptedAt: observed.toISOString(), mailbox: 'missing' }
            : { submission: result.kind === 'unavailable' ? 'unavailable' : 'rejected' };
        const outcome = decideInviteMailHealth({ ...probe, observedAt: observed.toISOString() }, previousState(row));
        if (outcome.state.observed !== observed.getTime()) return;

        const data = {
            subject: result.accepted ? result.subject : null,
            probeStartedAt: started,
            probeAcceptedAt: result.accepted ? observed : null,
            observedAt: observed,
            status: outcome.state.status ?? 'check-unavailable',
            incident: outcome.state.incident ?? null,
        };
        await tx.inviteMailHealth.upsert({ where: { id: MAIL_HEALTH_KEY }, create: { id: MAIL_HEALTH_KEY, ...data }, update: data });
    });
}

export async function recordProbeMailbox(subject: string, mailbox: MailboxOutcome, receivedAt?: Date, now = new Date()) {
    return transaction(async tx => {
        const row = await tx.inviteMailHealth.findUnique({ where: { id: MAIL_HEALTH_KEY } });
        if (!row?.probeStartedAt || !row.probeAcceptedAt || row.subject !== subject) return { result: 'stale' as const };
        if (row.status === 'delivered') return { result: 'recorded' as const };
        const outcome = decideInviteMailHealth({
            submission: 'accepted', mailbox, startedAt: row.probeStartedAt.toISOString(),
            acceptedAt: row.probeAcceptedAt.toISOString(), observedAt: now.toISOString(),
            receivedAt: receivedAt?.toISOString(),
        }, previousState(row));
        if (outcome.state.status === 'waiting') return { result: 'waiting' as const };
        if (outcome.state.observed !== now.getTime()) return { result: 'stale' as const };

        await tx.inviteMailHealth.update({
            where: { id: MAIL_HEALTH_KEY },
            data: {
                observedAt: now,
                status: outcome.state.status ?? 'check-unavailable',
                incident: outcome.state.incident ?? null,
                ...(outcome.state.status === 'delivered' ? { lastDeliveredAt: receivedAt } : {}),
            },
        });
        return { result: 'recorded' as const, notify: outcome.notify };
    });
}
