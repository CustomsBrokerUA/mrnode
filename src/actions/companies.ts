'use server';

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { revalidatePath } from "next/cache";
import { randomBytes } from "crypto";
import type { CompanyCustomsStatus } from "@/lib/company-customs-status";
import { COMPANY_IDENTIFIER_ERROR, normalizeCompanyIdentifier } from "@/lib/company-identifier";
import { archiveCompanyHref } from "@/lib/archive-company-link";
import { isArchiveFormRolloutEnabled } from "@/lib/archive-form-pilot";
import { readInviteToken } from "@/lib/invitation-token";
import { invitationAuthMode, matchesInvitationPilot, usesInvitationEmailVerification } from "@/lib/invitation-pilot";
import { getInvitationMailer, secureInvitationCodeHash, isInvitationCodeValid, newInvitationCode,
  INVITE_EMAIL_CODE_MS, INVITE_EMAIL_RESEND_MS } from "@/lib/invitation-email";
import { EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_MAX_SENDS, hasEmailCodeSecret } from "@/lib/email-verification-code";

// Request-time role checks are not enough when another session revokes access.
// Keep the caller's active membership in the same exact-company SQL query.
const companyReadRoles = ['OWNER', 'MEMBER', 'VIEWER'] as const;
const companyOperationRoles = ['OWNER', 'MEMBER'] as const;
const companyOwnerRoles = ['OWNER'] as const;

function companyMembershipScope(userId: string, roles: readonly string[]) {
  return { deletedAt: null, userCompanies: { some: { userId, isActive: true, role: { in: [...roles] } } } };
}

function hasReadRole(access: { success: boolean; role?: string }, roles: readonly string[]) {
  return access.success && !!access.role && roles.includes(access.role);
}

/**
 * Отримати всі компанії користувача
 */
export async function getUserCompanies(includeDeleted = false, includeCustomsStatus = false) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const userCompanies = await db.userCompany.findMany({
      where: {
        userId: session.user.id,
        isActive: true,
      },
      include: {
        company: {
          select: {
            id: true,
            name: true,
            edrpou: true,
            isActive: true,
            deletedAt: true,
            _count: {
              select: {
                declarations: true,
                syncHistory: true,
              }
            }
          }
        }
      },
      orderBy: {
        createdAt: 'desc',
      }
    });

    // Фільтруємо компанії
    const filteredCompanies = userCompanies.filter(
      uc => includeDeleted ? true : !uc.company.deletedAt
    );

    let customsStatuses = new Map<string, CompanyCustomsStatus>();
    let statusUnavailable = false;
    if (includeCustomsStatus) {
      try {
        const { readCompanyCustomsStatuses } = await import("@/lib/read-company-customs-status");
        customsStatuses = await readCompanyCustomsStatuses(
          session.user.id,
          filteredCompanies.filter(({ company }) => !company.deletedAt).map(({ company }) => company.id),
        );
      } catch {
        // A failed optional read must not prevent users from seeing their companies.
        statusUnavailable = true;
      }
    }

    return {
      success: true,
      companies: filteredCompanies.map(uc => ({
        id: uc.company.id,
        name: uc.company.name,
        edrpou: uc.company.edrpou,
        role: uc.role,
        isActive: uc.company.isActive,
        deletedAt: uc.company.deletedAt,
        declarationsCount: uc.company._count.declarations,
        syncHistoryCount: uc.company._count.syncHistory,
        isActiveCompany: uc.company.id === session.user.activeCompanyId,
        createdAt: uc.createdAt,
        ...(includeCustomsStatus && !uc.company.deletedAt ? {
          customsStatus: customsStatuses.get(uc.company.id)
            ?? (statusUnavailable ? { state: 'unavailable' as const, lastSuccessfulAt: null } : undefined),
        } : {}),
      }))
    };
  } catch (error: any) {
    console.error("Error getting user companies:", error);
    return { error: "Помилка отримання списку компаній" };
  }
}

/**
 * Отримати активну компанію користувача
 */
export async function getActiveCompany() {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { getActiveCompanyWithAccess } = await import("@/lib/company-access");
    const access = await getActiveCompanyWithAccess();
    if (!access.success || !access.companyId) {
      return { error: access.error || "Активна компанія не встановлена" };
    }

    const company = await db.company.findUnique({
      where: { id: access.companyId },
      select: {
        id: true,
        name: true,
        edrpou: true,
        isActive: true,
        deletedAt: true,
        customsToken: true,
      }
    });

    if (!company || company.deletedAt) {
      return { error: "Активна компанія не знайдена або недоступна" };
    }

    return {
      success: true,
      company: {
        id: company.id,
        name: company.name,
        edrpou: company.edrpou,
        role: access.role,
        isActive: company.isActive,
        hasToken: !!company.customsToken,
      }
    };
  } catch (error: any) {
    console.error("Error getting active company:", error);
    return { error: "Помилка отримання активної компанії" };
  }
}

/**
 * Змінити активну компанію
 */
export async function setActiveCompany(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user) {
      return { error: "Неавторизований доступ" };
    }

    // Отримати user.id з БД по email (якщо id немає в сесії)
    let userId = session.user.id;
    if (!userId && session.user.email) {
      const userByEmail = await db.user.findUnique({
        where: { email: session.user.email },
        select: { id: true }
      });
      if (userByEmail) {
        userId = userByEmail.id;
      }
    }

    if (!userId) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    // Оновити activeCompanyId в БД
    await db.user.update({
      where: { id: userId },
      data: { activeCompanyId: companyId },
    });

    // Оновити всі сторінки dashboard
    revalidatePath("/dashboard");
    revalidatePath("/dashboard/companies");

    // Оновити сесію через update (тільки для NextAuth)
    // Це викличе jwt callback з trigger === 'update'
    // Але це потребує клієнтського виклику update() з NextAuth

    return { success: true, companyId };
  } catch (error: any) {
    console.error("Error setting active company:", error);
    return { error: "Помилка зміни активної компанії" };
  }
}

/**
 * Отримати роль користувача в компанії
 */
export async function getUserCompanyRole(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    return {
      success: true,
      role: access.role,
    };
  } catch (error: any) {
    console.error("Error getting user company role:", error);
    return { error: "Помилка отримання ролі" };
  }
}

/**
 * Створити нову компанію
 */
export async function createCompany(data: { name: string; edrpou: string; customsToken: string }) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { name, customsToken } = data;

    if (!name || !customsToken) {
      return { error: "Вкажіть назву компанії й токен Держмитслужби" };
    }

    const edrpou = normalizeCompanyIdentifier(data.edrpou);
    if (!edrpou) return { error: COMPANY_IDENTIFIER_ERROR };

    // Creation never restores an existing tenant or changes its membership.
    const existingCompany = await db.company.findUnique({
      where: { edrpou },
      select: { id: true },
    });

    if (existingCompany) {
      return { error: "Не вдалося додати компанію. Якщо вас запросили, відкрийте запрошення. Свою видалену компанію можна відновити в розділі «Мої компанії»." };
    }

    // Створити нову компанію
    const { encrypt } = await import("@/lib/crypto");
    const encryptedToken = await encrypt(customsToken);

    const company = await db.company.create({
      data: {
        name,
        edrpou,
        customsToken: encryptedToken,
        isActive: true,
      }
    });

    // Додати користувача як власника
    await db.userCompany.create({
      data: {
        userId: session.user.id,
        companyId: company.id,
        role: "OWNER",
        isActive: true,
      }
    });

    // Встановити як активну компанію
    await db.user.update({
      where: { id: session.user.id },
      data: { activeCompanyId: company.id },
    });

    // Записати в аудит
    await db.companyAuditLog.create({
      data: {
        companyId: company.id,
        userId: session.user.id,
        userName: session.user.name || session.user.email,
        action: "CREATE_COMPANY",
        details: `Компанію створено користувачем`,
      }
    });

    revalidatePath("/dashboard");
    return { success: true, companyId: company.id };
  } catch (error: any) {
    console.error("Error creating company:", error);

    // Обробка помилок унікальності
    if (error.code === 'P2002') {
      if (error.meta?.target?.includes('edrpou')) {
        return { error: "Компанія з таким EDRPOU вже існує" };
      }
    }

    return { error: "Помилка створення компанії" };
  }
}

/**
 * Вийти з компанії (тільки для не-власників)
 */
export async function leaveCompany(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success) {
      return { error: access.error || "Компанія не знайдена або недоступна" };
    }

    // Власник не може вийти - тільки видалити компанію
    if (access.role === "OWNER") {
      return { error: "Власник не може вийти з компанії. Використайте функцію видалення компанії або передайте власність." };
    }

    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { name: true }
    });

    // Видалити зв'язок
    await db.userCompany.delete({
      where: {
        userId_companyId: {
          userId: session.user.id,
          companyId: companyId,
        }
      }
    });

    // Якщо це була активна компанія, встановити іншу або null
    if (session.user.activeCompanyId === companyId) {
      // Знайти першу доступну компанію
      const firstCompany = await db.userCompany.findFirst({
        where: {
          userId: session.user.id,
          isActive: true,
        },
        include: {
          company: {
            select: {
              deletedAt: true,
            }
          }
        }
      });

      const newActiveId = firstCompany && !firstCompany.company.deletedAt
        ? firstCompany.companyId
        : null;

      await db.user.update({
        where: { id: session.user.id },
        data: { activeCompanyId: newActiveId },
      });
    }

    // Записати в аудит
    await db.companyAuditLog.create({
      data: {
        companyId: companyId,
        userId: session.user.id,
        userName: session.user.name || session.user.email,
        action: "LEAVE_COMPANY",
        details: `Користувач вийшов з компанії${company?.name ? ` (${company.name})` : ''}`,
      }
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: any) {
    console.error("Error leaving company:", error);
    return { error: "Помилка виходу з компанії" };
  }
}

/**
 * Видалити компанію (м'яке видалення, тільки для OWNER)
 */
export async function deleteCompany(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success) {
      return { error: access.error || "Компанія не знайдена або вже видалена" };
    }

    // Тільки власник може видаляти
    if (access.role !== "OWNER") {
      return { error: "Тільки власник може видаляти компанію" };
    }

    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { deletedAt: true }
    });

    if (!company || company.deletedAt) {
      return { error: "Компанія не знайдена або вже видалена" };
    }

    // М'яке видалення
    await db.company.update({
      where: { id: companyId, ...companyMembershipScope(session.user.id, companyOwnerRoles) },
      data: {
        deletedAt: new Date(),
        isActive: false,
      }
    });

    // Якщо це була активна компанія, встановити іншу або null
    if (session.user.activeCompanyId === companyId) {
      // Знайти першу доступну компанію
      const firstCompany = await db.userCompany.findFirst({
        where: {
          userId: session.user.id,
          isActive: true,
          companyId: { not: companyId },
        },
        include: {
          company: {
            select: {
              deletedAt: true,
            }
          }
        }
      });

      const newActiveId = firstCompany && !firstCompany.company.deletedAt
        ? firstCompany.companyId
        : null;

      await db.user.update({
        where: { id: session.user.id },
        data: { activeCompanyId: newActiveId },
      });
    }

    // Записати в аудит
    await db.companyAuditLog.create({
      data: {
        companyId: companyId,
        userId: session.user.id,
        userName: session.user.name || session.user.email,
        action: "DELETE_COMPANY",
        details: `Компанію видалено (м'яке видалення)`,
      }
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: any) {
    console.error("Error deleting company:", error);
    return { error: "Помилка видалення компанії" };
  }
}

/**
 * Відновити компанію (тільки для OWNER)
 */
export async function restoreCompany(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId, { allowDeleted: true });
    if (!access.success) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    if (access.role !== 'OWNER') {
      return { error: "Тільки власник може відновлювати компанію" };
    }

    const company = await db.company.findUnique({
      where: { id: companyId },
      select: { deletedAt: true }
    });

    if (!company?.deletedAt) {
      return { error: "Компанія не видалена" };
    }

    // Перевірити чи не минуло 90 днів
    const daysSinceDeletion = Math.floor(
      (new Date().getTime() - company.deletedAt.getTime()) / (1000 * 60 * 60 * 24)
    );

    if (daysSinceDeletion > 90) {
      return { error: "Неможливо відновити компанію після 90 днів з моменту видалення" };
    }

    // Відновити компанію
    await db.company.update({
      where: { id: companyId, ...companyMembershipScope(session.user.id, companyOwnerRoles), deletedAt: company.deletedAt },
      data: {
        deletedAt: null,
        isActive: true,
      }
    });

    // Записати в аудит
    await db.companyAuditLog.create({
      data: {
        companyId: companyId,
        userId: session.user.id,
        userName: session.user.name || session.user.email,
        action: "RESTORE_COMPANY",
        details: `Компанію відновлено після видалення`,
      }
    });

    revalidatePath("/dashboard");
    return { success: true };
  } catch (error: any) {
    console.error("Error restoring company:", error);
    return { error: "Помилка відновлення компанії" };
  }
}

/**
 * Надіслати запрошення до компанії
 */
export async function inviteUser(companyId: string, email: string, role: 'MEMBER' | 'VIEWER') {
  try {

    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const userId = session.user.id;

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    if (access.role !== 'OWNER') {
      return { error: "Тільки власник може надсилати запрошення" };
    }

    if (typeof email !== 'string' || (role !== 'MEMBER' && role !== 'VIEWER')) {
      return { error: "Невірна адреса або роль" };
    }
    email = email.trim().toLowerCase();
    // Валідація email
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { error: "Невірний формат email" };
    }

    // Перевірити чи користувач вже учасник
    const existingUser = await db.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      include: {
        companies: {
          where: { companyId: companyId, isActive: true },
        }
      }
    });

    if (existingUser && existingUser.companies.length > 0) {
      return { error: "Користувач вже є учасником цієї компанії" };
    }

    const now = new Date();
    const pilot = matchesInvitationPilot(companyId, email, process.env, now);
    // A configured pilot cannot fall back to a no-code link when the mailer is unavailable.
    const secure = usesInvitationEmailVerification(companyId, email, process.env, now);
    if (secure && (!getInvitationMailer() || !hasEmailCodeSecret())) {
      return { error: "Пілотне запрошення ще не налаштовано. Зверніться до адміністратора." };
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Math.min(now.getTime() + 7 * 86_400_000, pilot?.ends.getTime() ?? Infinity));

    // Підготувати дані
    const invitationData: any = {
      companyId: companyId,
      email: email.toLowerCase(),
      role: role,
      token: token,
      invitedBy: userId,
      status: "PENDING",
      expiresAt: expiresAt,
      requiresEmailConfirmation: secure,
    };
    if (existingUser) invitationData.targetUserId = existingUser.id;

    let notificationCreated = false;

    // Транзакція створення
    const result = await db.$transaction(async (tx) => {
      const company = await tx.company.findFirst({
        where: { id: companyId, ...companyMembershipScope(userId, companyOwnerRoles) },
        select: { name: true },
      });
      if (!company) return null;
      const invitation = await tx.companyInvitation.create({
        data: invitationData
      });

      if (existingUser && !secure) {
        await tx.notification.create({
          data: {
            userId: existingUser.id,
            type: "COMPANY_INVITE",
            title: `Запрошення до компанії ${company?.name}`,
            message: `${session.user.name || session.user.email} запрошує вас приєднатися до компанії "${company?.name}" у ролі ${role === 'MEMBER' ? 'Учасника' : 'Спостерігача'}.`,
            data: {
              invitationId: invitation.id,
              companyId: companyId,
              companyName: company?.name,
              inviterName: session.user.name || session.user.email,
              role: role,
              token: token
            }
          }
        });
        notificationCreated = true;
      }

      await tx.companyAuditLog.create({
        data: {
          companyId: companyId,
          userId: userId,
          userName: session.user.name || session.user.email,
          action: "INVITE_USER",
          targetUserName: email,
          targetUserId: existingUser ? existingUser.id : null,
          newValue: JSON.stringify({ email, role, method: existingUser && !secure ? 'NOTIFICATION' : 'LINK' }),
          details: `Запрошення надіслано користувачу ${email} з роллю ${role}`,
        }
      });

      return invitation;
    }, { isolationLevel: 'Serializable' });
    if (!result) return { error: "Доступ власника змінився. Оновіть список." };

    revalidatePath("/dashboard/companies");

    if (notificationCreated) {
      return { success: true, method: 'NOTIFICATION', message: 'Користувача сповіщено про запрошення.' };
    } else {
      return { success: true, method: 'LINK', invitationId: result.id, token, pilotLink: secure };
    }
  } catch (error: any) {
    console.error("Error inviting user:", error);

    if (error.code === 'P2002' && error.meta?.target?.includes('email')) {
      return { error: "Запрошення для цього email вже існує" };
    }

    return { error: `Помилка надсилання запрошення: ${error.message}` };
  }
}

/**
 * Отримати запрошення компанії
 */
export async function getInvitations(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!hasReadRole(access, companyOwnerRoles)) {
      return { error: "Доступ заборонено. Тільки власник може переглядати запрошення." };
    }

    const now = new Date();
    // Keep active entries visible regardless of historical volume. No writes on reads.
    const pending = { status: "PENDING", expiresAt: { gt: now } };
    const company = companyMembershipScope(session.user.id, companyOwnerRoles);
    const [active, history] = await Promise.all([
      db.companyInvitation.findMany({ where: { companyId, company, ...pending }, orderBy: { createdAt: 'desc' } }),
      db.companyInvitation.findMany({ where: { companyId, company, NOT: pending }, orderBy: { createdAt: 'desc' }, take: 30 }),
    ]);
    if (!hasReadRole(await checkCompanyAccess(companyId), companyOwnerRoles)) {
      return { error: "Доступ до компанії заборонено" };
    }
    const updatedInvitations = [...active, ...history];
    return {
      success: true,
      invitations: updatedInvitations.map(inv => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        status: inv.status === "PENDING" && inv.expiresAt <= now ? "EXPIRED" : inv.status,
        expiresAt: inv.expiresAt,
        createdAt: inv.createdAt,
        acceptedAt: inv.acceptedAt,
      }))
    };
  } catch (error: any) {
    console.error("Error getting invitations:", error);
    return { error: "Помилка отримання запрошень" };
  }
}

/**
 * Скасувати запрошення
 */
export async function cancelInvitation(companyId: string, invitationId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success || access.role !== 'OWNER') {
      return { error: "Тільки власник може скасовувати запрошення" };
    }

    const invitation = await db.companyInvitation.findUnique({
      where: { id: invitationId },
    });

    if (!invitation || invitation.companyId !== companyId) {
      return { error: "Запрошення не знайдено" };
    }

    if (invitation.status !== "PENDING") {
      return { error: "Можна скасувати тільки активні запрошення" };
    }

    const now = new Date();
    const cancelled = await db.$transaction(async tx => {
      const result = await tx.companyInvitation.updateMany({
        where: { id: invitationId, companyId, status: "PENDING", expiresAt: { gt: now }, company: companyMembershipScope(session.user.id!, companyOwnerRoles) },
        data: { status: "CANCELLED", emailCodeHash: null, emailCodeExpiresAt: null, registrationVerifiedUserId: null },
      });
      if (!result.count) return false;
      await tx.companyAuditLog.create({
        data: { companyId, userId: session.user.id!, userName: session.user.name || session.user.email,
          action: "CANCEL_INVITATION", targetUserName: invitation.email, details: "Запрошення скасовано власником." },
      });
      return true;
    });
    if (!cancelled) return { error: "Запрошення вже не активне. Оновіть список." };

    revalidatePath("/dashboard/companies");
    return { success: true };
  } catch (error: any) {
    console.error("Error cancelling invitation:", error);
    return { error: "Помилка скасування запрошення" };
  }
}

/**
 * Отримати історію змін (аудит лог) компанії
 */
export async function getCompanyAuditLog(companyId: string, limit: number = 50) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!hasReadRole(access, companyReadRoles)) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    const logs = await db.companyAuditLog.findMany({
      where: {
        companyId: companyId,
        company: companyMembershipScope(session.user.id, companyReadRoles),
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: limit,
    });

    if (!hasReadRole(await checkCompanyAccess(companyId), companyReadRoles)) {
      return { error: "Доступ до компанії заборонено" };
    }
    return {
      success: true,
      logs: logs.map(log => ({
        id: log.id,
        userId: log.userId,
        userName: log.userName,
        action: log.action,
        targetUserId: log.targetUserId,
        targetUserName: log.targetUserName,
        oldValue: log.oldValue,
        newValue: log.newValue,
        details: log.details,
        createdAt: log.createdAt,
      }))
    };
  } catch (error: any) {
    console.error("Error getting audit log:", error);
    return { error: "Помилка отримання історії змін" };
  }
}

export async function getCompanyOperationLogs(companyId: string, limit: number = 50) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);
    if (!access.success) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    if (!hasReadRole(access, companyOperationRoles)) {
      return { error: "Недостатньо прав" };
    }

    const logs = await db.operationLog.findMany({
      where: {
        companyId: companyId,
        company: companyMembershipScope(session.user.id, companyOperationRoles),
      },
      orderBy: {
        createdAt: 'desc',
      },
      take: limit,
    });

    if (!hasReadRole(await checkCompanyAccess(companyId), companyOperationRoles)) {
      return { error: "Недостатньо прав" };
    }
    return {
      success: true,
      logs: (logs || []).map((log: any) => ({
        id: log.id,
        operation: log.operation,
        status: log.status,
        details: log.details,
        meta: log.meta,
        startedAt: log.startedAt,
        finishedAt: log.finishedAt,
        durationMs: log.durationMs,
        createdAt: log.createdAt,
      })),
    };
  } catch (error: any) {
    console.error("Error getting operation logs:", error);
    return { error: "Помилка отримання операцій" };
  }
}

/**
 * Отримати список учасників компанії
 */
export async function getCompanyMembers(companyId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);

    if (!hasReadRole(access, companyReadRoles)) {
      return { error: access.error || "Доступ до компанії заборонено" };
    }

    const members = await db.userCompany.findMany({
      where: {
        companyId: companyId,
        isActive: true,
        company: companyMembershipScope(session.user.id, companyReadRoles),
      },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            fullName: true,
          }
        }
      },
      orderBy: {
        role: 'desc',
      }
    });

    if (!hasReadRole(await checkCompanyAccess(companyId), companyReadRoles)) {
      return { error: "Доступ до компанії заборонено" };
    }
    return {
      success: true,
      members: members.map(m => ({
        userId: m.userId,
        email: m.user.email,
        fullName: m.user.fullName,
        role: m.role,
        joinedAt: m.createdAt,
      }))
    };
  } catch (error: any) {
    console.error("Error getting company members:", error);
    return { error: "Помилка отримання списку учасників" };
  }
}

/**
 * Змінити роль учасника (тільки OWNER)
 */
export async function updateMemberRole(companyId: string, userId: string, newRole: 'MEMBER' | 'VIEWER') {
  try {
    // Server Actions accept runtime input, not only the TypeScript union.
    if (newRole !== 'MEMBER' && newRole !== 'VIEWER') return { error: "Неприпустима роль учасника" };
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    // Тільки власник може змінювати ролі
    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);

    if (!access.success) return { error: access.error };
    if (access.role !== 'OWNER') {
      return { error: "Тільки власник може змінювати ролі учасників" };
    }

    // Не можна змінювати роль самому собі через цю функцію
    if (userId === session.user.id) {
      return { error: "Не можна змінити власну роль" };
    }

    const targetUserCompany = await db.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId: userId,
          companyId: companyId,
        }
      }
    });

    if (!targetUserCompany || !targetUserCompany.isActive) {
      return { error: "Користувач не є учасником компанії" };
    }

    if (targetUserCompany.role !== 'MEMBER' && targetUserCompany.role !== 'VIEWER') {
      return { error: "Не можна змінити роль власника або невідому роль. Використайте передачу власності." };
    }

    const changed = await db.$transaction(async tx => {
      const result = await tx.userCompany.updateMany({
        where: {
          id: targetUserCompany.id, companyId, userId, isActive: true,
          role: targetUserCompany.role,
          company: companyMembershipScope(session.user.id!, companyOwnerRoles),
        },
        data: { role: newRole },
      });
      if (result.count !== 1) return false;
      const targetUser = await tx.user.findUnique({ where: { id: userId }, select: { email: true, fullName: true } });
      await tx.companyAuditLog.create({
        data: {
          companyId, userId: session.user.id!, userName: session.user.name || session.user.email,
          action: "CHANGE_ROLE", targetUserId: userId, targetUserName: targetUser?.fullName || targetUser?.email,
          oldValue: targetUserCompany.role, newValue: newRole,
          details: `Роль змінено з ${targetUserCompany.role} на ${newRole}`,
        },
      });
      return true;
    }, { isolationLevel: 'Serializable' });
    if (!changed) return { error: "Доступ власника або роль учасника змінилися. Оновіть список." };

    revalidatePath("/dashboard/companies");
    return { success: true };
  } catch (error: any) {
    console.error("Error updating member role:", error);
    return { error: "Помилка зміни ролі" };
  }
}

/**
 * Видалити учасника з компанії (тільки OWNER)
 */
export async function removeCompanyMember(companyId: string, userId: string) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return { error: "Неавторизований доступ" };
    }

    const { checkCompanyAccess } = await import("@/lib/company-access");
    const access = await checkCompanyAccess(companyId);

    if (!access.success) return { error: access.error };
    if (access.role !== 'OWNER') {
      return { error: "Тільки власник може видаляти учасників" };
    }

    if (userId === session.user.id) {
      return { error: "Не можна видалити самого себе. Використайте видалення компанії." };
    }

    const targetUserCompany = await db.userCompany.findUnique({
      where: {
        userId_companyId: {
          userId: userId,
          companyId: companyId,
        }
      }
    });

    if (!targetUserCompany || !targetUserCompany.isActive) {
      return { error: "Користувач не є учасником компанії" };
    }

    if (targetUserCompany.role === 'OWNER') {
      return { error: "Не можна видалити власника" };
    }

    const targetUser = await db.user.findUnique({ where: { id: userId }, select: { email: true, fullName: true } });
    const removed = await db.$transaction(async tx => {
      const result = await tx.userCompany.deleteMany({
        where: { id: targetUserCompany.id, companyId, userId, isActive: true, role: { not: 'OWNER' }, company: companyMembershipScope(session.user.id!, companyOwnerRoles) },
      });
      if (!result.count) return false;
      await tx.companyInvitation.updateMany({
        where: { companyId, status: 'PENDING', OR: [
          { targetUserId: userId },
          ...(targetUser?.email ? [{ email: { equals: targetUser.email, mode: 'insensitive' as const } }] : []),
        ] },
        data: { status: 'CANCELLED', emailCodeHash: null, emailCodeExpiresAt: null, registrationVerifiedUserId: null },
      });
      await tx.companyAuditLog.create({
        data: { companyId, userId: session.user.id!, userName: session.user.name || session.user.email,
          action: 'REMOVE_MEMBER', targetUserId: userId, targetUserName: targetUser?.fullName || targetUser?.email,
          details: 'Доступ учасника відкликано; невикористані запрошення скасовано.' },
      });
      return true;
    }, { isolationLevel: 'Serializable' });
    if (!removed) return { error: "Учасника вже видалено або його роль змінилася. Оновіть список." };

    revalidatePath("/dashboard/companies");
    return { success: true };
  } catch (error: any) {
    console.error("Error removing member:", error);
    return { error: "Помилка видалення учасника" };
  }
}

/**
 * Отримати дані про запрошення по токену
 */
const invalidInvite = "Запрошення недійсне або строк його дії минув.";
const wrongInviteAccount = "Це запрошення призначене для іншої електронної адреси.";
const inviteSignInRequired = "Увійдіть в акаунт, щоб продовжити.";
const codeRequired = "Підтвердьте пошту кодом з листа. Якщо код прострочився, надішліть новий.";
const pilotEnded = "Строк пілотного запрошення минув. Попросіть власника створити нове посилання.";

function validInvitation(invitation: {
  status: string; expiresAt: Date; role: string; company: { isActive: boolean; deletedAt: Date | null };
}, now: Date) {
  return invitation.status === "PENDING" && invitation.expiresAt > now &&
    (invitation.role === "MEMBER" || invitation.role === "VIEWER") &&
    invitation.company.isActive && !invitation.company.deletedAt;
}

function matchesInvitationAccount(invitation: { email: string; targetUserId: string | null }, account: {
  id?: string; email?: string | null;
}) {
  return account.email?.toLowerCase() === invitation.email.toLowerCase() &&
    (!invitation.targetUserId || invitation.targetUserId === account.id);
}

export async function getInvitationByToken(token: string) {
  if (!readInviteToken(token)) return { error: "Запрошення не знайдено" };
  try {
    const [invitation, session] = await Promise.all([
      db.companyInvitation.findUnique({
        where: { token },
        include: { company: { select: { name: true, isActive: true, deletedAt: true } } },
      }),
      auth(),
    ]);
    if (!invitation) return { error: "Запрошення не знайдено" };
    if (invitation.status === "ACCEPTED") return { error: "Це запрошення вже прийнято." };
    const now = new Date();
    if (!validInvitation(invitation, now)) return { error: invalidInvite };
    const status = invitationAuthMode(invitation, process.env, now);
    if (status === 'reissue') return { error: pilotEnded };

    return { invitation: {
      companyName: invitation.company.name,
      role: invitation.role,
      needsEmailCode: status === "code",
      verifiedDuringRegistration: !!session?.user?.id && matchesInvitationAccount(invitation, session.user) &&
        invitation.registrationVerifiedUserId === session.user.id,
      legacyCodeInFlight: !!session?.user?.id && matchesInvitationAccount(invitation, session.user) &&
        !!invitation.emailCodeHash && !invitation.emailCodeHash.startsWith("v2:") &&
        !!invitation.emailCodeExpiresAt && invitation.emailCodeExpiresAt > now,
      mode: !session?.user?.id ? "guest" : matchesInvitationAccount(invitation, session.user) ? "recipient" : "other",
    } as const };
  } catch {
    return { error: "Не вдалося перевірити запрошення." };
  }
}

export async function sendInvitationEmailCode(token: string) {
  if (!readInviteToken(token)) return { error: invalidInvite };
  const account = (await auth())?.user;
  if (!account?.id || !account.email) return { error: inviteSignInRequired };
  const mail = getInvitationMailer();
  if (!mail || !hasEmailCodeSecret()) return { error: "Підтвердження пошти тимчасово недоступне. Спробуйте пізніше." };

  try {
    const now = new Date();
    const invitation = await db.companyInvitation.findUnique({
      where: { token },
      include: { company: { select: { isActive: true, deletedAt: true } } },
    });
    if (!invitation || !validInvitation(invitation, now) || invitationAuthMode(invitation, process.env, now) !== "code") {
      return { error: invalidInvite };
    }
    if (!matchesInvitationAccount(invitation, account)) return { error: wrongInviteAccount };

    if (invitation.registrationVerifiedUserId === account.id) return { error: "Пошту вже підтверджено." };
    const activeWindow = !!invitation.emailCodeExpiresAt && invitation.emailCodeExpiresAt > now;
    if (activeWindow && (invitation.emailCodeAttempts >= EMAIL_CODE_MAX_ATTEMPTS ||
        invitation.emailCodeSends >= EMAIL_CODE_MAX_SENDS)) {
      return { error: "Вичерпано ліміт. Спробуйте знову, коли код прострочиться." };
    }
    let code = newInvitationCode();
    let emailCodeHash = secureInvitationCodeHash(invitation.id, account.id, code);
    while (emailCodeHash === invitation.emailCodeHash) {
      code = newInvitationCode();
      emailCodeHash = secureInvitationCodeHash(invitation.id, account.id, code);
    }
    const emailCodeExpiresAt = new Date(now.getTime() + INVITE_EMAIL_CODE_MS);
    const reserved = await db.companyInvitation.updateMany({
      where: {
        id: invitation.id, status: "PENDING", expiresAt: { gt: now },
        emailCodeHash: invitation.emailCodeHash, emailCodeExpiresAt: invitation.emailCodeExpiresAt,
        emailCodeAttempts: invitation.emailCodeAttempts, emailCodeSends: invitation.emailCodeSends,
        registrationVerifiedUserId: invitation.registrationVerifiedUserId,
        OR: [
          { emailCodeExpiresAt: null },
          { emailCodeExpiresAt: { lte: new Date(emailCodeExpiresAt.getTime() - INVITE_EMAIL_RESEND_MS) } },
        ],
      },
      data: { emailCodeHash, emailCodeExpiresAt,
        emailCodeAttempts: activeWindow ? invitation.emailCodeAttempts : 0,
        emailCodeSends: activeWindow ? invitation.emailCodeSends + 1 : 1 },
    });
    if (!reserved.count) return { error: "Зачекайте хвилину перед повторним надсиланням." };

    try {
      await mail(invitation.email, code);
    } catch {
      // Only clear the same reservation; a newer code or acceptance must not be overwritten.
      await db.companyInvitation.updateMany({
        where: { id: invitation.id, emailCodeHash, status: "PENDING" },
        data: { emailCodeHash: null },
      });
      return { error: "Не вдалося надіслати код. Спробуйте ще раз." };
    }
    return { success: true };
  } catch {
    return { error: "Не вдалося надіслати код. Спробуйте пізніше." };
  }
}

export async function acceptInvitation(token: string, code?: string, openLegacyCompany = false) {
  if (!readInviteToken(token)) return { error: invalidInvite };
  const account = (await auth())?.user;
  if (!account?.id || !account.email) return { error: inviteSignInRequired };
  const userId = account.id;
  const archiveRollout = isArchiveFormRolloutEnabled();

  try {
    const result = await db.$transaction(async tx => {
      const now = new Date();
      const invitation = await tx.companyInvitation.findUnique({
        where: { token },
        include: { company: { select: { isActive: true, deletedAt: true } } },
      });
      if (!invitation || !validInvitation(invitation, now)) return { error: invalidInvite };
      if (!matchesInvitationAccount(invitation, account)) return { error: wrongInviteAccount };
      const status = invitationAuthMode(invitation, process.env, now);
      if (status === 'reissue') return { error: pilotEnded };
      const requiresCode = status === "code" && invitation.registrationVerifiedUserId !== userId;
      if (requiresCode) {
        if (invitation.emailCodeAttempts >= EMAIL_CODE_MAX_ATTEMPTS) {
          return { error: "Забагато спроб. Запросіть новий код після завершення строку дії поточного." };
        }
        if (!isInvitationCodeValid(invitation, userId, code, now)) {
          if (invitation.emailCodeHash && invitation.emailCodeExpiresAt && invitation.emailCodeExpiresAt > now &&
            typeof code === "string" && code.trim()) {
            await tx.companyInvitation.updateMany({
              where: { id: invitation.id, status: "PENDING", emailCodeHash: invitation.emailCodeHash,
                emailCodeExpiresAt: { gt: now }, emailCodeAttempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
              data: { emailCodeAttempts: { increment: 1 } },
            });
          }
          return { error: codeRequired };
        }
      }

      const claimed = await tx.companyInvitation.updateMany({
        where: { id: invitation.id, status: "PENDING", expiresAt: { gt: now }, emailCodeHash: invitation.emailCodeHash,
          company: { isActive: true, deletedAt: null },
          ...(requiresCode ? { emailCodeExpiresAt: { gt: now }, emailCodeAttempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } } : {}),
          ...(status === "code" && !requiresCode ? { registrationVerifiedUserId: userId } : {}),
        },
        data: { status: "ACCEPTED", acceptedAt: now, emailCodeHash: null, emailCodeExpiresAt: null },
      });
      if (!claimed.count) return { error: invalidInvite };

      const memberKey = { userId_companyId: { userId, companyId: invitation.companyId } };
      const existing = await tx.userCompany.findUnique({ where: memberKey });
      if (!existing) {
        await tx.userCompany.create({
          data: { userId, companyId: invitation.companyId, role: invitation.role, isActive: true },
        });
      } else if (!existing.isActive) {
        await tx.userCompany.updateMany({
          where: { userId, companyId: invitation.companyId, isActive: false },
          data: { isActive: true, role: invitation.role },
        });
      }
      if (archiveRollout) {
        // Initialize a missing default for older screens, but never replace another company's selection.
        await tx.user.updateMany({
          where: { id: userId, activeCompanyId: null }, data: { activeCompanyId: invitation.companyId },
        });
      } else if (openLegacyCompany) {
        await tx.user.update({ where: { id: userId }, data: { activeCompanyId: invitation.companyId } });
      }
      await tx.companyAuditLog.create({
        data: {
          companyId: invitation.companyId, userId, userName: account.name || invitation.email,
          action: "JOIN_COMPANY", details: "Користувач прийняв запрошення до компанії.",
        },
      });
      return { success: true as const, archiveHref: archiveRollout ? archiveCompanyHref([invitation.companyId]) : undefined };
    });
    if (result.success) revalidatePath("/dashboard", "layout");
    return result;
  } catch {
    return { error: "Не вдалося прийняти запрошення. Спробуйте ще раз." };
  }
}

export async function rejectInvitation(token: string) {
  if (!readInviteToken(token)) return { error: invalidInvite };
  const account = (await auth())?.user;
  if (!account?.id || !account.email) return { error: inviteSignInRequired };
  try {
    const changed = await db.companyInvitation.updateMany({
      where: { token, requiresEmailConfirmation: false, email: { equals: account.email, mode: "insensitive" },
        OR: [{ targetUserId: account.id }, { targetUserId: null }],
        status: "PENDING", expiresAt: { gt: new Date() } },
      data: { status: "REJECTED", emailCodeHash: null, emailCodeExpiresAt: null },
    });
    return changed.count ? { success: true } : { error: invalidInvite };
  } catch {
    return { error: "Не вдалося відхилити запрошення." };
  }
}
