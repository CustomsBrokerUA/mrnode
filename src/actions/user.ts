'use server';

import { detachLocalAliasesForWholeCompany } from '@/lib/local-alias-mutation-guard';
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { lockDeclarationChanges } from "@/lib/declaration-change-lock";
import { revalidatePath } from "next/cache";
import bcrypt from 'bcryptjs';
import { z } from 'zod';

export async function getUserProfile() {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return null;
    }

    const user = await db.user.findUnique({
        where: { email: session.user.email },
        select: {
            fullName: true,
            email: true,
            createdAt: true,
            activeCompanyId: true,
            activeCompany: {
                select: {
                    id: true,
                    name: true,
                    edrpou: true
                }
            },
            company: { // Legacy support
                select: {
                    id: true,
                    name: true,
                    edrpou: true
                }
            }
        }
    });

    if (!user) return null;

    // Normalize for the client: use activeCompany if available, otherwise legacy company
    const normalizedUser = {
        ...user,
        company: user.activeCompany || user.company
    };

    return normalizedUser;
}

// Schema for updating profile
const UpdateProfileSchema = z.object({
    fullName: z.string().min(1, "Ім'я не може бути порожнім").max(100, "Ім'я занадто довге").optional(),
});

// Schema for changing password
const ChangePasswordSchema = z.object({
    currentPassword: z.string().min(6, "Пароль має містити мінімум 6 символів"),
    newPassword: z.string().min(6, "Новий пароль має містити мінімум 6 символів"),
    confirmPassword: z.string().min(6, "Підтвердження пароля має містити мінімум 6 символів"),
}).refine((data) => data.newPassword === data.confirmPassword, {
    message: "Паролі не співпадають",
    path: ["confirmPassword"],
});

/**
 * Update user profile (fullName)
 */
export async function updateUserProfile(formData: FormData) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    try {
        const fullName = formData.get('fullName') as string | null;

        // Validate input
        const validatedFields = UpdateProfileSchema.safeParse({ fullName });

        if (!validatedFields.success) {
            return {
                error: validatedFields.error.issues[0]?.message || "Помилка валідації"
            };
        }

        // Update user profile
        await db.user.update({
            where: { email: session.user.email },
            data: {
                fullName: validatedFields.data.fullName || null,
            }
        });

        revalidatePath("/dashboard/settings");
        return { success: true, message: "Профіль успішно оновлено" };

    } catch (error: any) {
        console.error("Error updating profile:", error);
        return { error: "Помилка оновлення профілю: " + (error.message || "Невідома помилка") };
    }
}

/**
 * Change user password
 */
export async function changeUserPassword(formData: FormData) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    try {
        const currentPassword = formData.get('currentPassword') as string;
        const newPassword = formData.get('newPassword') as string;
        const confirmPassword = formData.get('confirmPassword') as string;

        // Validate input
        const validatedFields = ChangePasswordSchema.safeParse({
            currentPassword,
            newPassword,
            confirmPassword
        });

        if (!validatedFields.success) {
            return {
                error: validatedFields.error.issues[0]?.message || "Помилка валідації"
            };
        }

        // Get current user to verify password
        const user = await db.user.findUnique({
            where: { email: session.user.email },
            select: { passwordHash: true }
        });

        if (!user?.passwordHash) {
            return { error: "Спочатку створіть пароль у налаштуваннях Google." };
        }

        // Verify current password
        const passwordsMatch = await bcrypt.compare(validatedFields.data.currentPassword, user.passwordHash);

        if (!passwordsMatch) {
            return { error: "Поточний пароль невірний" };
        }

        // Check if new password is different from current
        const newPasswordMatches = await bcrypt.compare(validatedFields.data.newPassword, user.passwordHash);

        if (newPasswordMatches) {
            return { error: "Новий пароль має відрізнятись від поточного" };
        }

        // Hash and update password
        const hashedPassword = await bcrypt.hash(validatedFields.data.newPassword, 10);

        await db.user.update({
            where: { email: session.user.email },
            data: {
                passwordHash: hashedPassword,
            }
        });

        revalidatePath("/dashboard/settings");
        return { success: true, message: "Пароль успішно змінено" };

    } catch (error: any) {
        console.error("Error changing password:", error);
        return { error: "Помилка зміни пароля: " + (error.message || "Невідома помилка") };
    }
}

export async function getAccountDeletionImpact() {
    const email = (await auth())?.user?.email;
    if (!email || email === 'test@gmail.com') return { ok: false } as const;

    try {
        const user = await db.user.findUnique({ where: { email }, select: { id: true } });
        if (!user) return { ok: false } as const;

        // Match deleteAccount's current ownership rule, including inactive ownership records.
        const soleOwnerCount = await db.userCompany.count({
            where: {
                userId: user.id,
                role: 'OWNER',
                company: { userCompanies: { none: { role: 'OWNER', userId: { not: user.id } } } },
            },
        });
        return { ok: true, soleOwnerCount } as const;
    } catch {
        return { ok: false } as const;
    }
}

/**
 * Delete user account
 */
export async function deleteAccount(formData: FormData): Promise<{ success: true; error?: never } | { error: string; success?: never }> {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    if (session.user.email === 'test@gmail.com') {
        return { error: "Демонстраційний акаунт не можна видалити" };
    }

    try {
        const password = formData.get('password') as string;
        const deleteData = formData.get('deleteData') === 'true';

        // 1. Verify password
        const user = await db.user.findUnique({
            where: { email: session.user.email },
            select: { id: true, passwordHash: true }
        });

        if (!user?.passwordHash) return { error: "Спочатку створіть пароль у налаштуваннях Google." };

        const passwordMatch = await bcrypt.compare(password, user.passwordHash);
        if (!passwordMatch) {
            return { error: "Невірний пароль" };
        }

        return await db.$transaction(async (tx) => {
            // Verify against the row being deleted without holding locks during bcrypt.
            const [current] = await tx.$queryRaw<Array<{ passwordHash: string | null }>>`
                SELECT "passwordHash" FROM "User" WHERE "id" = ${user.id} FOR UPDATE
            `;
            if (current?.passwordHash !== user.passwordHash) {
                return { error: "Не вдалося підтвердити пароль. Спробуйте ще раз." };
            }

            if (deleteData) {
                const owned = await tx.userCompany.findMany({
                    where: { userId: user.id, role: 'OWNER' },
                    select: { companyId: true },
                });
                const companyIds = owned.map(({ companyId }) => companyId).sort();

                // Sync, restoration and archive deletion use this same guard. Wait for
                // every company in a stable order before taking company/membership locks.
                for (const companyId of companyIds) await lockDeclarationChanges(tx, companyId);

                for (const companyId of companyIds) {
                    // Company lock blocks new membership FK checks; row locks cover
                    // concurrent role changes on existing memberships.
                    const rows = await tx.$queryRaw<Array<{ id: string }>>`
                        SELECT "id" FROM "Company" WHERE "id" = ${companyId} FOR UPDATE
                    `;
                    if (rows.length === 0) continue;
                    const memberships = await tx.$queryRaw<Array<{ userId: string; role: string }>>`
                        SELECT "userId", "role" FROM "UserCompany"
                        WHERE "companyId" = ${companyId} ORDER BY "id" FOR UPDATE
                    `;
                    const owners = memberships.filter(({ role }) => role === 'OWNER');
                    if (owners.length !== 1 || owners[0].userId !== user.id) continue;

                    await detachLocalAliasesForWholeCompany(tx, companyId);
                    await tx.declaration.deleteMany({ where: { companyId } });
                    await tx.company.delete({ where: { id: companyId } });
                }
            }

            await tx.user.delete({ where: { id: user.id } });
            return { success: true };
        }, { isolationLevel: 'ReadCommitted', timeout: 15_000 });

    } catch (error: any) {
        console.error("Error deleting account:", error);
        return { error: "Помилка видалення акаунту. Спробуйте пізніше." };
    }
}
