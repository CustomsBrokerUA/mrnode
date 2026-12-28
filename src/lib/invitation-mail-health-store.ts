import 'server-only';
import { db } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { AUTO_MAIL_HEALTH_KEY, observerStatus, type ObserverResult } from "./invite-mail-observer";
import { isLegacyProbeForSlot, type ActiveProbe, type ProbeSubmission, type ProbeObservation } from './active-mail-monitor';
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

export function readAutomaticMailHealth() {
    return db.inviteMailHealth.findUnique({ where: { id: AUTO_MAIL_HEALTH_KEY } });
}

export async function recordAutomaticMailHealth(input: ObserverResult, now = new Date()) {
    return transaction(async tx => {
        const id = AUTO_MAIL_HEALTH_KEY;
        const row = await tx.inviteMailHealth.findUnique({ where: { id } });
        if (row?.probeStartedAt && row.probeStartedAt > input.started) return { saved: false, cleanup: false };
        const status = observerStatus(input.mailbox);
        if (row?.probeStartedAt?.getTime() === input.started.getTime() && row.status === 'delivered') {
            return { saved: true, cleanup: status === 'delivered' &&
                !!input.received && row.lastDeliveredAt?.getTime() === input.received.getTime() };
        }
        if (row && row.observedAt > now) return { saved: false, cleanup: false };
        // Do not let an unavailable retry erase evidence of a mail problem for this slot.
        if (row?.probeStartedAt?.getTime() === input.started.getTime() &&
            ['spam', 'not-delivered'].includes(row.status) && status === 'check-unavailable') {
            return { saved: false, cleanup: false };
        }
        const data = {
            // Legacy push reports observation time/bucket, not provider acceptance.
            // Never carry active-only subject/acceptance evidence into this row.
            subject: null,
            probeAcceptedAt: null,
            probeStartedAt: input.started,
            observedAt: now,
            status,
            incident: status === 'delivered' ? null : status,
            lastDeliveredAt: status === 'delivered' ? input.received : row?.lastDeliveredAt ?? null,
        };
        await tx.inviteMailHealth.upsert({ where: { id }, create: { id, ...data }, update: data });
        return { saved: true, cleanup: status === 'delivered' };
    });
}

// One globally claimed slot, durable across process restarts. No provider call inside the transaction.
export async function claimActiveMailProbe(subject: string, now: Date) {
    return transaction(async tx => {
        const id = AUTO_MAIL_HEALTH_KEY;
        const row = await tx.inviteMailHealth.findUnique({ where: { id } });
        if (row?.subject === subject || isLegacyProbeForSlot(row, subject) || (row?.probeStartedAt && row.probeStartedAt > now)) return false;
        if (row?.probeAcceptedAt && now.getTime()-row.probeAcceptedAt.getTime() < 2*60*60_000 &&
            ['waiting','check-unavailable'].includes(row.status)) return false;
        const incident = row?.incident === 'not-delivered' && !row.probeAcceptedAt ? null : row?.incident ?? null;
        const data = {subject, probeStartedAt: now, probeAcceptedAt: null, observedAt: now,
            status:'sending', incident};
        await tx.inviteMailHealth.upsert({where:{id},create:{id,...data},update:data});
        return true;
    });
}
export async function finishActiveMailProbe(subject: string, started: Date, result: ProbeSubmission) {
    const now = new Date();
    const accepted = result.accepted === true && result.subject === subject;
    const status = accepted ? 'waiting' : 'kind' in result && result.kind === 'provider-failure'
        ? 'provider-rejected' : 'check-unavailable';
    await db.inviteMailHealth.updateMany({
        where:{id:AUTO_MAIL_HEALTH_KEY,subject,probeStartedAt:started,status:'sending'},
        data:{probeAcceptedAt:accepted ? now : null,observedAt:now,status,...(!accepted ? {incident:status}: {})}
    });
}
export async function saveActiveMailObservation(probe: ActiveProbe, result: ProbeObservation) {
    if (!probe.subject || !probe.probeAcceptedAt || !probe.probeStartedAt) return;
    const now = new Date();
    if (now.getTime()-probe.probeAcceptedAt.getTime()<10*60_000) return;
    const received = result.receivedAt;
    if (received && (received<probe.probeStartedAt || received>now || !Number.isFinite(received.getTime()))) return;
    if (result.mailbox==='unavailable' && ['not-delivered','spam','delivered'].includes(probe.status)) return;
    const status=observerStatus(result.mailbox);
    await db.inviteMailHealth.updateMany({
        where:{id:AUTO_MAIL_HEALTH_KEY,subject:probe.subject,probeStartedAt:probe.probeStartedAt,
            probeAcceptedAt:probe.probeAcceptedAt,observedAt:probe.observedAt},
        data:{observedAt:now,status,incident:status==='delivered'?null:status,
            ...(status==='delivered'&&received ? {lastDeliveredAt:received}:{})}
    });
}
