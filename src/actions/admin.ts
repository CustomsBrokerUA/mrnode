'use server';

import { ADMIN_EMAIL, currentAccessAdmin, DEMO_ACCESS_ERROR, isSharedDemoAccount } from '@/lib/admin-company-access';
import { lockDeclarationChanges } from '@/lib/declaration-change-lock';
import { db } from '@/lib/db';
import { revalidatePath } from 'next/cache';

export async function listUsersWithCompanies(params?: {
  query?: string;
  page?: number;
  pageSize?: number;
}) {
  if (!(await currentAccessAdmin())) return { error: 'Дія недоступна.' };

  const query = (params?.query || '').trim();
  const pageSizeRaw = params?.pageSize ?? 50;
  const pageSize = Math.min(Math.max(Number(pageSizeRaw) || 50, 1), 200);
  const pageRaw = params?.page ?? 1;
  const page = Math.max(Number(pageRaw) || 1, 1);
  const skip = (page - 1) * pageSize;

  const where = query
    ? {
        OR: [
          { email: { contains: query, mode: 'insensitive' as const } },
          { fullName: { contains: query, mode: 'insensitive' as const } },
        ],
      }
    : {};

  const [total, users] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
      select: {
        id: true,
        email: true,
        fullName: true,
        role: true,
        activeCompanyId: true,
        createdAt: true,
        companies: {
          where: {
            company: { deletedAt: null },
          },
          orderBy: { createdAt: 'asc' },
          select: {
            role: true,
            isActive: true,
            companyId: true,
            company: {
              select: {
                id: true,
                name: true,
                edrpou: true,
              },
            },
          },
        },
      },
    }),
  ]);

  return {
    success: true,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    users: users.map((u) => ({
      id: u.id,
      email: u.email,
      isDemoAccount: isSharedDemoAccount(u.email),
      canDeleteAccount: u.role !== 'ADMIN' && u.email !== ADMIN_EMAIL && !isSharedDemoAccount(u.email),
      fullName: u.fullName,
      activeCompanyId: u.activeCompanyId,
      createdAt: u.createdAt,
      companies: u.companies.map((uc) => ({
        role: uc.role,
        isActive: uc.isActive,
        companyId: uc.companyId,
        company: uc.company,
      })),
    })),
  };
}

async function changeMembership(
  adminId: string,
  userId: string,
  companyId: string,
  isActive: boolean,
) {
  return db.$transaction(async (tx) => {
    await lockDeclarationChanges(tx, companyId);
    const [user, company, membership] = await Promise.all([
      tx.user.findUnique({ where: { id: userId }, select: { email: true, activeCompanyId: true, companyId: true } }),
      tx.company.findUnique({ where: { id: companyId }, select: { id: true, name: true, edrpou: true, deletedAt: true } }),
      tx.userCompany.findUnique({ where: { userId_companyId: { userId, companyId } }, select: { id: true, role: true, isActive: true } }),
    ]);
    if (!user) return { error: 'Користувача не знайдено' };
    if (!company || company.deletedAt) return { error: 'Компанію не знайдено або вона видалена' };
    if (isActive && isSharedDemoAccount(user.email)) return { error: DEMO_ACCESS_ERROR };
    if (!membership && !isActive) return { error: 'Доступ до компанії не знайдено' };

    const { deletedAt: _deletedAt, ...companyInfo } = company;
    const success = { success: true, userEmail: user.email, company: companyInfo };
    if (membership?.isActive === isActive) return success;

    if (!isActive && membership?.role === 'OWNER' &&
      !(await tx.userCompany.count({ where: { companyId, isActive: true, role: 'OWNER', userId: { not: userId } } }))) {
      return { error: 'Не можна вимкнути доступ останньому власнику компанії.' };
    }

    if (membership) {
      await tx.userCompany.update({ where: { id: membership.id }, data: { isActive } });
    } else {
      await tx.userCompany.create({ data: { userId, companyId, role: 'MEMBER', isActive: true } });
    }
    if (!isActive && (user.activeCompanyId === companyId || user.companyId === companyId)) {
      const fallback = await tx.userCompany.findFirst({
        where: { userId, isActive: true, company: { deletedAt: null } },
        orderBy: [{ createdAt: 'asc' }, { companyId: 'asc' }],
        select: { companyId: true },
      });
      await tx.user.update({
        where: { id: userId },
        data: { activeCompanyId: fallback?.companyId ?? null, companyId: fallback?.companyId ?? null },
      });
    }
    await tx.operationLog.create({
      data: {
        operation: 'ADMIN_SET_USER_COMPANY_ACCESS', status: 'success', userId: adminId,
        meta: { targetUserId: userId, companyId, companyEdrpou: company.edrpou, isActive },
        finishedAt: new Date(),
      },
    });
    return success;
  }, { isolationLevel: 'ReadCommitted' });
}

function refreshAdminAccessViews() {
  revalidatePath('/dashboard/admin');
  revalidatePath('/dashboard/admin/companies');
  revalidatePath('/dashboard');
  revalidatePath('/dashboard/companies');
}

export async function adminSetUserCompanyAccess(params: { userId: string; companyId: string; isActive: boolean }) {
  const admin = await currentAccessAdmin();
  if (!admin) return { error: 'Дія недоступна.' };
  const { userId, companyId, isActive } = params ?? {};
  if (typeof userId !== 'string' || !userId.trim() || typeof companyId !== 'string' ||
    !companyId.trim() || typeof isActive !== 'boolean') return { error: 'Вкажи користувача, компанію та дію.' };
  const result = await changeMembership(admin.id, userId.trim(), companyId.trim(), isActive);
  if ("success" in result && result.success) refreshAdminAccessViews();
  return result;
}

export async function adminSetUserActiveCompany(params: { userId: string; companyId: string }) {
  const admin = await currentAccessAdmin();
  if (!admin) return { error: 'Дія недоступна.' };
  const userId = typeof params?.userId === 'string' ? params.userId.trim() : '';
  const companyId = typeof params?.companyId === 'string' ? params.companyId.trim() : '';
  if (!userId || !companyId) return { error: 'Вкажи користувача й компанію.' };

  const result = await db.$transaction(async (tx) => {
    await lockDeclarationChanges(tx, companyId);
    const membership = await tx.userCompany.findUnique({
      where: { userId_companyId: { userId, companyId } },
      select: { isActive: true, company: { select: { deletedAt: true } }, user: { select: { email: true, activeCompanyId: true } } },
    });
    if (!membership?.isActive || membership.company.deletedAt) {
      return { error: 'Спочатку надай користувачу доступ до цієї компанії.' };
    }
    if (isSharedDemoAccount(membership.user.email)) return { error: DEMO_ACCESS_ERROR };
    if (membership.user.activeCompanyId === companyId) return { success: true };
    await tx.user.update({ where: { id: userId }, data: { activeCompanyId: companyId, companyId } });
    await tx.operationLog.create({
      data: {
        operation: 'ADMIN_SET_USER_ACTIVE_COMPANY', status: 'success', userId: admin.id,
        meta: { targetUserId: userId, companyId }, finishedAt: new Date(),
      },
    });
    return { success: true };
  }, { isolationLevel: 'ReadCommitted' });
  if ("success" in result && result.success) refreshAdminAccessViews();
  return result;
}

export async function attachCompanyToUser(params: { userEmail: string; companyEdrpou: string }) {
  const admin = await currentAccessAdmin();
  if (!admin) return { error: 'Дія недоступна.' };
  const userEmail = typeof params?.userEmail === 'string' ? params.userEmail.trim().toLowerCase() : '';
  const companyEdrpou = typeof params?.companyEdrpou === 'string' ? params.companyEdrpou.trim() : '';
  if (!userEmail || !companyEdrpou) return { error: 'Вкажи email користувача й код компанії.' };
  if (isSharedDemoAccount(userEmail)) return { error: DEMO_ACCESS_ERROR };
  const [user, company] = await Promise.all([
    db.user.findUnique({ where: { email: userEmail }, select: { id: true } }),
    db.company.findUnique({ where: { edrpou: companyEdrpou }, select: { id: true } }),
  ]);
  if (!user) return { error: 'Користувача не знайдено' };
  if (!company) return { error: 'Компанію не знайдено або вона видалена' };
  const result = await changeMembership(admin.id, user.id, company.id, true);
  if ("success" in result && result.success) refreshAdminAccessViews();
  return result;
}
