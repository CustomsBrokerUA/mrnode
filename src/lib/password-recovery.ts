import 'server-only';
import bcrypt from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';
import {
    buildRecoveryLink, makeResetToken, normalizeRecoveryEmail, readResetPassword, readResetToken,
    recoveryDigest, RESET_LINK_LIFETIME_MS, RESET_MAIL_RETRY_MS,
} from './password-recovery-policy';

type RecoveryConfig = { pilotEmail: string; origin: string };
type Database = Pick<PrismaClient, 'user' | 'passwordReset' | '$executeRaw' | '$transaction'>;
type Mail = (email: string, link: string) => Promise<void>;

export async function issueRecoveryLink(db: Database, config: RecoveryConfig, email: string, mail: Mail, now = new Date()) {
    if (email !== config.pilotEmail) return false;
    const users = await db.user.findMany({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true, email: true, passwordHash: true, role: true },
        take: 2,
    });
    if (users.length !== 1 || users[0].role === 'ADMIN' || !users[0].passwordHash) return false;
    const user = users[0];
    const secret = makeResetToken();
    const digest = recoveryDigest('token', secret);
    const fingerprint = recoveryDigest('credential', users[0].passwordHash);
    const expiresAt = new Date(now.getTime() + RESET_LINK_LIFETIME_MS);
    // Keep one active reservation. An unauthenticated request cannot replace
    // an already-issued link, and concurrency cannot send duplicate emails.
    // Prisma DateTime columns here are UTC timestamps without a time zone.
    const count = await db.$executeRaw`
        INSERT INTO "PasswordReset" ("userId", "tokenDigest", "credentialDigest", "destination", "expiresAt")
        VALUES (${user.id}, ${digest}, ${fingerprint}, ${user.email}, (${expiresAt}::timestamptz AT TIME ZONE 'UTC'))
        ON CONFLICT ("userId") DO UPDATE SET
            "tokenDigest" = EXCLUDED."tokenDigest",
            "credentialDigest" = EXCLUDED."credentialDigest",
            "destination" = EXCLUDED."destination",
            "expiresAt" = EXCLUDED."expiresAt",
            "consumedAt" = NULL
        WHERE "PasswordReset"."expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
    `;
    if (!count) return false;
    try {
        await mail(user.email, buildRecoveryLink(config.origin, secret));
    } catch {
        // A retry is possible after a short pause. If accepted but the reply
        // was lost, the user can request another link rather than using it.
        const failedAt = new Date();
        await db.passwordReset.updateMany({
            where: { userId: user.id, tokenDigest: digest, consumedAt: null },
            data: { consumedAt: failedAt, expiresAt: new Date(failedAt.getTime() + RESET_MAIL_RETRY_MS) },
        });
        return false;
    }
    return true;
}

export async function consumeRecoveryLink(db: Database, config: RecoveryConfig, token: unknown, password: unknown, confirm: unknown,
    clock: () => Date = () => new Date()): Promise<{ ok: true; email: string } | { ok: false }> {
    const value = readResetToken(token);
    const validPassword = readResetPassword(password, confirm);
    if (!value || !validPassword) return { ok: false };
    const tokenDigest = recoveryDigest('token', value);
    const row = await db.passwordReset.findUnique({
        where: { tokenDigest },
        include: { user: { select: { email: true, passwordHash: true, sessionVersion: true, role: true } } },
    });
    if (!row?.user.passwordHash || row.consumedAt || row.expiresAt <= clock() || row.user.role === 'ADMIN' ||
        row.destination !== row.user.email || normalizeRecoveryEmail(row.user.email) !== config.pilotEmail ||
        row.credentialDigest !== recoveryDigest('credential', row.user.passwordHash)) return { ok: false };
    const passwordHash = await bcrypt.hash(validPassword, 10);
    const changed = await db.$transaction(async tx => {
        const now = clock();
        const claim = await tx.passwordReset.updateMany({
            where: { userId: row.userId, tokenDigest, consumedAt: null, expiresAt: { gt: now } },
            data: { consumedAt: now },
        });
        if (claim.count !== 1) return false;
        const update = await tx.user.updateMany({
            where: { id: row.userId, email: row.destination, role: { not: 'ADMIN' },
                sessionVersion: row.user.sessionVersion, passwordHash: row.user.passwordHash },
            data: { passwordHash, sessionVersion: { increment: 1 } },
        });
        return update.count === 1;
    });
    return changed ? { ok: true, email: row.destination } : { ok: false };
}
