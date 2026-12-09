'use server';

import bcrypt from 'bcryptjs';
import { randomUUID } from 'node:crypto';
import { db } from '@/lib/db';
import { Prisma } from '@prisma/client';
import { RegisterSchema } from '@/schemas';
import { getRegistrationMailer } from '@/lib/invitation-email';
import { readInviteToken } from '@/lib/invitation-token';
import { invitationAuthMode, usesRegistrationEmailVerification } from '@/lib/invitation-pilot';
import { emailCodeDigest, EMAIL_CODE_LIFETIME_MS, EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_MAX_SENDS,
    EMAIL_CODE_RESEND_MS, hasEmailCodeSecret, newEmailCode, verifyEmailCode } from '@/lib/email-verification-code';
import { z } from 'zod';

const unavailable = 'Не вдалося надіслати код. Спробуйте пізніше.';
const expired = 'Код прострочився. Почніть підтвердження пошти знову.';
const present = 'Пошту вже зареєстровано або підтвердження триває. Якщо ви вже маєте акаунт, увійдіть.';
const challengeIdSchema = z.string().uuid();
const emailSchema = z.string().trim().toLowerCase().max(254).email();

const budgetBusy = 'Надсилання тимчасово обмежене. Спробуйте трохи пізніше.';
class RegistrationBudgetReached extends Error {}

// The public form has an independent sending budget so it cannot consume the whole mail quota.
// Charge before delivery, including provider failures; roll back partial reservations atomically.
async function reserveRegistrationMail(tx: Prisma.TransactionClient, now: Date) {
    const slots = [
        { key: now.toISOString().slice(0, 10), ms: 86_400_000, limit: 48 },
        { key: now.toISOString().slice(0, 13), ms: 3_600_000, limit: 12 },
    ];
    for (const slot of slots) {
        const until = new Date((Math.floor(now.getTime() / slot.ms) + 1) * slot.ms);
        const applied = await tx.$executeRaw`
            INSERT INTO "RegistrationMailBudget" ("windowKey", "count", "expiresAt")
            VALUES (${slot.key}, 1, ${until})
            ON CONFLICT ("windowKey") DO UPDATE SET "count" = "RegistrationMailBudget"."count" + 1
            WHERE "RegistrationMailBudget"."count" < ${slot.limit}
        `;
        if (!applied) throw new RegistrationBudgetReached();
    }
}

function readNewPassword(value: unknown) {
    const password = RegisterSchema.shape.password.max(72).safeParse(value);
    return password.success && Buffer.byteLength(password.data, 'utf8') <= 72 ? password.data : null;
}

export async function beginRegistration(value: unknown, rawInvite?: string, rawPassword?: string) {
    const emailResult = emailSchema.safeParse(value);
    if (!emailResult.success) return { error: 'Вкажіть дійсну електронну пошту.' };
    const email = emailResult.data;
    const password = readNewPassword(rawPassword);
    if (!password) return { error: 'Вкажіть пароль від 6 символів. Якщо пароль дуже довгий, скоротіть його.' };

    try {
        const now = new Date();
        const existing = await db.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
        if (existing) return { error: present };
        const token = readInviteToken(rawInvite);
        const invitation = token ? await db.companyInvitation.findFirst({
            where: { token, status: 'PENDING', expiresAt: { gt: now },
                company: { isActive: true, deletedAt: null } },
            select: { id: true, email: true, companyId: true, targetUserId: true, role: true, requiresEmailConfirmation: true },
        }) : null;
        if (rawInvite && (!invitation || invitation.email.toLowerCase() !== email || invitation.targetUserId ||
            !['MEMBER', 'VIEWER'].includes(invitation.role) ||
            invitationAuthMode(invitation, process.env, now) !== 'code')) {
            return { error: 'Використайте пошту із чинного запрошення.' };
        }

        if (!invitation && !usesRegistrationEmailVerification(email, false, process.env, now)) {
            const passwordHash = await bcrypt.hash(password, 10);
            // Don't create a legacy account if the pilot was switched on while preparing the hash.
            if (usesRegistrationEmailVerification(email, false)) return { error: 'Налаштування змінилися. Спробуйте ще раз.' };
            try {
                await db.user.create({ data: { email, passwordHash } });
                return { registered: true as const };
            } catch (error) {
                if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return { error: present };
                return { error: 'Не вдалося створити акаунт. Спробуйте пізніше.' };
            }
        }

        const mail = getRegistrationMailer();
        if (!mail || !hasEmailCodeSecret()) return { error: unavailable };
        const id = randomUUID();
        const code = newEmailCode();
        // Reserve before sending. The continuation ID stays in the registration browser, not in email.
        // An active reservation cannot be replaced by another browser that merely knows the email.
        const reservation = { id, email, invitationId: invitation?.id ?? null,
            codeDigest: emailCodeDigest('registration', [id, email], code), lastSentAt: now,
            expiresAt: new Date(now.getTime() + EMAIL_CODE_LIFETIME_MS) };
        const reserved = await db.$transaction(async tx => {
            await tx.registrationChallenge.deleteMany({ where: { email, expiresAt: { lte: now } } });
            const available = await tx.registrationChallenge.createMany({ data: [reservation], skipDuplicates: true });
            if (available.count) await reserveRegistrationMail(tx, now);
            return available;
        });
        if (!reserved.count) return { error: present };
        try {
            await mail(email, code);
        } catch {
            await db.registrationChallenge.updateMany({ where: { id, codeDigest: reservation.codeDigest },
                data: { codeDigest: '', expiresAt: new Date(now.getTime() + EMAIL_CODE_RESEND_MS) } });
            return { error: unavailable };
        }
        return { challengeId: id };
    } catch (error) {
        return { error: error instanceof RegistrationBudgetReached ? budgetBusy : unavailable };
    }
}

export async function resendRegistrationCode(id: string) {
    if (!challengeIdSchema.safeParse(id).success) return { error: expired };
    const mail = getRegistrationMailer();
    if (!mail || !hasEmailCodeSecret()) return { error: unavailable };
    try {
        const now = new Date();
        const row = await db.registrationChallenge.findUnique({ where: { id } });
        if (!row || row.expiresAt <= now ||
            (!row.invitationId && !usesRegistrationEmailVerification(row.email, false, process.env, now))) return { error: expired };
        if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS || row.sends >= EMAIL_CODE_MAX_SENDS) {
            return { error: 'Вичерпано ліміт. Спробуйте знову після завершення строку дії коду.' };
        }
        let code = newEmailCode();
        let codeDigest = emailCodeDigest('registration', [id, row.email], code);
        while (codeDigest === row.codeDigest) {
            code = newEmailCode();
            codeDigest = emailCodeDigest('registration', [id, row.email], code);
        }
        const claimed = await db.$transaction(async tx => {
            const moved = await tx.registrationChallenge.updateMany({
                where: { id, codeDigest: row.codeDigest, expiresAt: { gt: now }, attempts: { lt: EMAIL_CODE_MAX_ATTEMPTS },
                    sends: { lt: EMAIL_CODE_MAX_SENDS }, lastSentAt: { lte: new Date(now.getTime() - EMAIL_CODE_RESEND_MS) } },
                data: { codeDigest, expiresAt: new Date(now.getTime() + EMAIL_CODE_LIFETIME_MS), lastSentAt: now, sends: { increment: 1 } },
            });
            if (moved.count) await reserveRegistrationMail(tx, now);
            return moved;
        });
        if (!claimed.count) return { error: 'Зачекайте хвилину перед повторним надсиланням.' };
        try {
            await mail(row.email, code);
        } catch {
            await db.registrationChallenge.updateMany({ where: { id, codeDigest }, data: { codeDigest: '' } });
            return { error: unavailable };
        }
        return { success: true };
    } catch (error) {
        return { error: error instanceof RegistrationBudgetReached ? budgetBusy : unavailable };
    }
}

export async function confirmRegistration(id: string, code: string, password: string) {
    if (!challengeIdSchema.safeParse(id).success || typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
        return { error: 'Введіть 6 цифр із листа.' };
    }
    const newPassword = readNewPassword(password);
    if (!newPassword) {
        return { error: 'Вкажіть пароль від 6 символів. Якщо пароль дуже довгий, скоротіть його.' };
    }
    try {
        // The password never gets stored until the code is verified. Unknown/invalid codes avoid bcrypt work.
        const startedAt = new Date();
        const row = await db.registrationChallenge.findUnique({ where: { id } });
        if (!row || row.expiresAt <= startedAt ||
            (!row.invitationId && !usesRegistrationEmailVerification(row.email, false, process.env, startedAt))) return { error: expired };
        if (row.attempts >= EMAIL_CODE_MAX_ATTEMPTS) return { error: 'Забагато спроб. Зачекайте, доки код прострочиться.' };
        if (!verifyEmailCode('registration', [id, row.email], code, row.codeDigest)) {
            await db.registrationChallenge.updateMany({
                where: { id, codeDigest: row.codeDigest, expiresAt: { gt: startedAt }, attempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
                data: { attempts: { increment: 1 } },
            });
            return { error: 'Код не підходить. Перевірте цифри або надішліть новий код.' };
        }
        const passwordHash = await bcrypt.hash(newPassword, 10);

        return await db.$transaction(async tx => {
            const now = new Date();
            if (!row.invitationId && !usesRegistrationEmailVerification(row.email, false, process.env, now)) return { error: expired };
            const claimed = await tx.registrationChallenge.deleteMany({
                where: { id, codeDigest: row.codeDigest, expiresAt: { gt: now }, attempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
            });
            if (!claimed.count) return { error: expired };
            const existing = await tx.user.findFirst({ where: { email: { equals: row.email, mode: 'insensitive' } }, select: { id: true } });
            if (existing) return { error: present };
            const user = await tx.user.create({ data: { email: row.email, passwordHash }, select: { id: true } });

            const invitation = row.invitationId ? await tx.companyInvitation.findUnique({
                where: { id: row.invitationId }, select: { token: true, email: true, companyId: true, role: true, requiresEmailConfirmation: true, targetUserId: true },
            }) : null;
            if (invitation && invitationAuthMode(invitation, process.env, now) === 'code') {
                const verified = await tx.companyInvitation.updateMany({
                    where: { id: row.invitationId!, requiresEmailConfirmation: invitation.requiresEmailConfirmation,
                        status: 'PENDING', expiresAt: { gt: now }, targetUserId: null,
                        registrationVerifiedUserId: null, role: { in: ['MEMBER', 'VIEWER'] },
                        email: { equals: row.email, mode: 'insensitive' }, company: { isActive: true, deletedAt: null } },
                    data: { registrationVerifiedUserId: user.id, emailCodeHash: null, emailCodeExpiresAt: null },
                });
                if (verified.count) return { success: true, invite: invitation.token };
            }
            return { success: true, invite: undefined };
        });
    } catch {
        return { error: 'Не вдалося підтвердити реєстрацію. Спробуйте ще раз.' };
    }
}
