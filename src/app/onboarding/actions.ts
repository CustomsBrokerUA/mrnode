'use server';

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { encrypt } from "@/lib/crypto";
import { COMPANY_IDENTIFIER_ERROR, normalizeCompanyIdentifier } from "@/lib/company-identifier";

export async function saveProfileData(prevState: any, formData: FormData) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    const firstName = (formData.get("firstName") as string | null)?.trim() || "";
    const lastName = (formData.get("lastName") as string | null)?.trim() || "";

    const fullName = `${firstName} ${lastName}`.trim();

    if (!fullName) {
        return { error: "Ім'я та прізвище є обов'язковими" };
    }

    try {
        await db.user.update({
            where: { email: session.user.email },
            data: {
                fullName,
            }
        });

        revalidatePath("/dashboard");
        revalidatePath("/dashboard/settings");
        return { success: true };
    } catch (error: any) {
        console.error("Onboarding Profile Error:", error);
        return { error: "Помилка збереження профілю: " + (error.message || "Невідома помилка") };
    }
}

const invitationRequired = "Не вдалося підключити компанію. Якщо приєднуєтесь до команди, відкрийте запрошення від власника. Якщо створюєте нову компанію, перевірте її код.";

function formText(formData: FormData, key: string): string {
    const value = formData.get(key);
    return typeof value === "string" ? value.trim() : "";
}

export async function saveCompanyData(_prevState: unknown, formData: FormData) {
    const account = (await auth())?.user;
    if (!account?.email) return { error: "Неавторизований доступ" };
    const email = account.email;
    const edrpou = normalizeCompanyIdentifier(formData.get("edrpou"));
    if (!edrpou) return { error: COMPANY_IDENTIFIER_ERROR };

    try {
        const userId = account.id || (await db.user.findUnique({
            where: { email }, select: { id: true },
        }))?.id;
        if (!userId) return { error: "Неавторизований доступ" };

        const result = await db.$transaction(async (tx) => {
            const existing = await tx.company.findUnique({ where: { edrpou }, select: { id: true } });
            if (existing) {
                // Invitations are accepted by their own authenticated flow. Onboarding never grants or reactivates membership.
                const selected = await tx.user.updateMany({
                    where: {
                        id: userId,
                        companies: { some: {
                            companyId: existing.id,
                            isActive: true,
                            role: { in: ["OWNER", "MEMBER", "VIEWER"] },
                            company: { isActive: true, deletedAt: null },
                        } },
                    },
                    data: { activeCompanyId: existing.id },
                });
                return selected.count === 1 ? { success: true } : { error: invitationRequired };
            }

            const name = formText(formData, "companyName");
            const token = formText(formData, "token");
            if (!name || !token) return { error: "Для нової компанії вкажіть назву й токен Держмитслужби" };
            const company = await tx.company.create({
                data: { name, edrpou, customsToken: await encrypt(token) }, select: { id: true },
            });
            await tx.userCompany.create({ data: { userId, companyId: company.id, role: "OWNER", isActive: true } });
            await tx.user.update({ where: { id: userId }, data: { activeCompanyId: company.id, companyId: company.id } });
            return { success: true };
        }, { isolationLevel: "Serializable" });

        if (result.success) revalidatePath("/dashboard");
        return result;
    } catch (error: unknown) {
        // Never turn a concurrent create into implicit access to the company created by the other request.
        if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
            return { error: invitationRequired };
        }
        return { error: "Не вдалося зберегти дані компанії. Спробуйте ще раз." };
    }
}
