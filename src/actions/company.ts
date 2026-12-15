'use server';

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { z } from 'zod';

// Schema for updating customs token
const UpdateCustomsTokenSchema = z.object({
    customsToken: z.string().min(1, "Токен не може бути порожнім"),
});

/**
 * Update company customs token
 */
export async function updateCustomsToken(formData: FormData, expectedCompanyId?: string, ownerOnly = false, mode?: "selected") {
    const session = await auth();

    if (!session || !session.user || !session.user.email || session.user.email === "test@gmail.com") {
        return { error: "Неавторизований доступ" };
    }

    try {
        // Використовувати activeCompanyId замість user.company
        const explicit = mode === "selected";
        if (mode !== undefined && (!explicit || typeof expectedCompanyId !== "string" || !/^[\w-]{1,128}$/.test(expectedCompanyId) || !session.user.id)) {
            return { error: "Компанія недоступна." };
        }
        const accessHelpers = await import("@/lib/company-access");
        const access = explicit ? await accessHelpers.checkCompanyAccess(expectedCompanyId!) : await accessHelpers.getActiveCompanyWithAccess();
        
        if (!access.success || !access.companyId) {
            return { error: "Активна компанія не встановлена або недоступна" };
        }

        if (expectedCompanyId && (access.companyId !== expectedCompanyId || !session.user.id)) {
            return { error: "Активна компанія змінилася. Відкрийте налаштування знову." };
        }

        // Тільки OWNER та MEMBER можуть оновлювати токен
        if (access.role !== 'OWNER' && (ownerOnly || access.role !== 'MEMBER')) {
            return { error: "Недостатньо прав для оновлення токену" };
        }

        const customsToken = formData.get('customsToken') as string;

        // Validate input
        const validatedFields = UpdateCustomsTokenSchema.safeParse({ customsToken });
        
        if (!validatedFields.success) {
            return { 
                error: validatedFields.error.issues[0]?.message || "Помилка валідації" 
            };
        }

        // Шифрувати токен
        const { encrypt } = await import("@/lib/crypto");
        const encryptedToken = await encrypt(validatedFields.data.customsToken);

        // Update company token
        await db.company.update({
            where: {
                id: access.companyId,
                ...(expectedCompanyId ? { isActive: true, deletedAt: null, userCompanies: { some: {
                    userId: session.user.id!, isActive: true, role: ownerOnly ? 'OWNER' : { in: ['OWNER', 'MEMBER'] },
                    ...(!explicit && { user: { activeCompanyId: expectedCompanyId } }),
                } } } : {}),
            },
            data: {
                customsToken: encryptedToken,
            }
        });

        revalidatePath("/dashboard/settings");
        return { success: true, message: "Токен митниці успішно оновлено" };

    } catch (error: any) {
        if (expectedCompanyId) return { error: "Не вдалося оновити токен. Перевірте доступ до вибраної компанії." };
        console.error("Error updating customs token:", error);
        return { error: "Помилка оновлення токену: " + (error.message || "Невідома помилка") };
    }
}

/**
 * Get company info (for settings page)
 */
export async function getCompanyInfo(selectedCompanyId?: string) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return null;
    }

    try {
        // Використовувати activeCompanyId замість user.company
        const accessHelpers = await import("@/lib/company-access");
        const explicit = selectedCompanyId !== undefined;
        if (explicit && (typeof selectedCompanyId !== "string" || !/^[\w-]{1,128}$/.test(selectedCompanyId) || !session.user.id)) return null;
        const access = explicit ? await accessHelpers.checkCompanyAccess(selectedCompanyId) : await accessHelpers.getActiveCompanyWithAccess();
        
        if (!access.success || !access.companyId) {
            return null;
        }

        const company = await db.company.findUnique({
            where: { id: access.companyId, ...(explicit && { isActive: true, deletedAt: null,
                userCompanies: { some: { userId: session.user.id!, isActive: true, role: access.role } },
            }) },
            select: {
                id: true,
                name: true,
                edrpou: true,
                customsToken: true,
                isActive: true,
                createdAt: true,
            }
        });

        if (!company) {
            return null;
        }

        return {
            id: company.id,
            name: company.name,
            edrpou: company.edrpou,
            hasToken: !!company.customsToken,
            role: access.role,
            isActive: company.isActive,
            createdAt: company.createdAt,
        };
    } catch (error: any) {
        console.error("Error getting company info:", error);
        return null;
    }
}
