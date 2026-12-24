import 'server-only';
import bcrypt from 'bcryptjs';
import type { PrismaClient } from '@prisma/client';
import {
    buildRecoveryLink, makeResetToken, normalizeRecoveryEmail, readResetPassword, readResetToken,
    passwordRecoveryCredential, recoveryDigest, eligiblePasswordRecoveryUser, recoveryMayBeRequested, RESET_LINK_LIFETIME_MS, RESET_MAIL_RETRY_MS, type RecoveryConfig,
} from './password-recovery-policy';

type RateDB = Pick<PrismaClient, '$executeRaw'>;
type Database = Pick<PrismaClient, 'user' | 'passwordReset' | '$executeRaw' | '$transaction'>;
type Mail = (email: string, link: string) => Promise<void>;
type RecoveryUser = { email: string; role: string; passwordHash: string | null; recoveryLockedAt?: Date | null; googleIdentity: { canRecoverByEmail: boolean } | null };
function recoveryPath(user: RecoveryUser, config: RecoveryConfig) {
    const email = normalizeRecoveryEmail(user.email);
    // The live administrator is recognized by email even when its stored role is legacy BROKER.
    if (user.recoveryLockedAt != null || !email || email === 'andrii@brokerua.com' || email === 'test@gmail.com' || user.role === 'ADMIN') return null;
    if (user.passwordHash && email === config.pilotEmail) return 'pilot';
    if (eligiblePasswordRecoveryUser(config, user)) return 'public-password';
    return config.googleRegistration && user.googleIdentity?.canRecoverByEmail ? 'google-signup' : null;
}

class BudgetReached extends Error {}
async function reserveSignupRecoveryBudget(db: RateDB, now: Date) {
    for (const [unit, span, ceiling] of [['day', 86_400_000, 16], ['hour', 3_600_000, 4]] as const) {
        const slot = Math.floor(now.getTime() / span);
        const key = `google-recovery:${unit}:${slot}`;
        const until = new Date((slot + 1) * span);
        const changed = await db.$executeRaw`
            INSERT INTO "RegistrationMailBudget" ("windowKey", "count", "expiresAt")
            VALUES (${key}, 1, (${until}::timestamptz AT TIME ZONE 'UTC'))
            ON CONFLICT ("windowKey") DO UPDATE SET "count" = "RegistrationMailBudget"."count" + 1
            WHERE "RegistrationMailBudget"."count" < ${ceiling}
        `;
        if (!changed) throw new BudgetReached();
    }
}

class RecoveryBudgetReached extends Error {}
async function reservePublicRecoveryMail(tx: RateDB, now: Date) {
    for (const [unit, ms, limit] of [['day', 86_400_000, 16], ['hour', 3_600_000, 4]] as const) {
        const slot = Math.floor(now.getTime() / ms);
        const key = `password-recovery:${unit}:${slot}`;
        const expiresAt = new Date((slot + 1) * ms);
        const count = await tx.$executeRaw`
            INSERT INTO "RegistrationMailBudget" ("windowKey", "count", "expiresAt")
            VALUES (${key}, 1, (${expiresAt}::timestamptz AT TIME ZONE 'UTC'))
            ON CONFLICT ("windowKey") DO UPDATE SET "count" = "RegistrationMailBudget"."count" + 1
            WHERE "RegistrationMailBudget"."count" < ${limit}
        `;
        if (!count) throw new RecoveryBudgetReached();
    }
}

export async function issueRecoveryLink(db: Database, config: RecoveryConfig, email: string, mail: Mail, now = new Date()) {
    if (!recoveryMayBeRequested(config, email)) return false;
    const users = await db.user.findMany({
        where: { email: { equals: email, mode: 'insensitive' } },
        select: { id: true, email: true, passwordHash: true, recoveryLockedAt: true, role: true, googleIdentity: { select: { canRecoverByEmail: true } } },
        take: 2,
    });
    if (users.length !== 1) return false;
    const user = users[0];
    const path = recoveryPath(user, config);
    if (!path) return false;
    const secret = makeResetToken();
    const digest = recoveryDigest('token', secret);
    const fingerprint = passwordRecoveryCredential(user.passwordHash);
    const expiresAt = new Date(now.getTime() + RESET_LINK_LIFETIME_MS);
    // Keep one active reservation. An unauthenticated request cannot replace
    // an already-issued link, and concurrency cannot send duplicate emails.
    // Prisma DateTime columns here are UTC timestamps without a time zone.
    const reserveLink = (tx: RateDB) => tx.$executeRaw`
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
    let count: number;
    try {
        count = path === 'pilot' ? await reserveLink(db) : await db.$transaction(async tx => {
            const reserved = await reserveLink(tx);
            if (reserved) {
                if (path === 'google-signup') await reserveSignupRecoveryBudget(tx, now);
                else await reservePublicRecoveryMail(tx, now);
            }
            return reserved;
        });
    } catch (error) {
        if (error instanceof BudgetReached || error instanceof RecoveryBudgetReached) return false;
        throw error;
    }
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
        include: { user: { select: { email: true, passwordHash: true, sessionVersion: true, recoveryLockedAt: true, role: true, googleIdentity: { select: { canRecoverByEmail: true } } } } },
    });
    if (!row || row.consumedAt || row.expiresAt <= clock() || row.destination !== row.user.email ||
        row.credentialDigest !== passwordRecoveryCredential(row.user.passwordHash)) return { ok: false };
    const path = recoveryPath(row.user, config);
    if (!path) return { ok: false };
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
                sessionVersion: row.user.sessionVersion, passwordHash: row.user.passwordHash, recoveryLockedAt: null,
                ...(path === 'google-signup' ? { googleIdentity: { is: { canRecoverByEmail: true } } } : {}) },
            data: { passwordHash, sessionVersion: { increment: 1 } },
        });
        return update.count === 1;
    });
    return changed ? { ok: true, email: row.destination } : { ok: false };
}
