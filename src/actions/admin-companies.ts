'use server';

import { auth } from '@/auth';
import { currentAccessAdmin, DEMO_ACCESS_ERROR, isSharedDemoAccount } from '@/lib/admin-company-access';
import { lockDeclarationChanges } from '@/lib/declaration-change-lock';
import { db } from '@/lib/db';
import { revalidatePath } from 'next/cache';

const ADMIN_EMAIL = 'andrii@brokerua.com';

type CompanyRole = 'OWNER' | 'MEMBER' | 'VIEWER';

export async function listCompanyAnomalies(params?: {
  query?: string;
  includeDeleted?: boolean;
  onlyNoUsers?: boolean;
  onlyNoOwner?: boolean;
  onlyMultiOwner?: boolean;
  page?: number;
  pageSize?: number;
}) {
  const session = await auth();

  if (!session?.user?.email) {
    return { error: 'Неавторизований доступ' };
  }

  if (session.user.email !== ADMIN_EMAIL) {
    return { error: 'Forbidden' };
  }

  const query = (params?.query || '').trim();
  const includeDeleted = Boolean(params?.includeDeleted);
  const onlyNoUsers = Boolean(params?.onlyNoUsers);
  const onlyNoOwner = Boolean(params?.onlyNoOwner);
  const onlyMultiOwner = Boolean(params?.onlyMultiOwner);

  const pageSizeRaw = params?.pageSize ?? 50;
  const pageSize = Math.min(Math.max(Number(pageSizeRaw) || 50, 1), 200);
  const pageRaw = params?.page ?? 1;
  const page = Math.max(Number(pageRaw) || 1, 1);
  const skip = (page - 1) * pageSize;

  const companyBaseWhere: any = {
    ...(includeDeleted ? {} : { deletedAt: null }),
    ...(query
      ? {
          OR: [
            { edrpou: { contains: query, mode: 'insensitive' as const } },
            { name: { contains: query, mode: 'insensitive' as const } },
          ],
        }
      : {}),
  };

  let multiOwnerCompanyIds: string[] = [];
  if (onlyMultiOwner) {
    const candidateCompanyIds = (
      await db.company.findMany({
        where: companyBaseWhere,
        select: { id: true },
        take: 5000,
      })
    ).map((c) => c.id);

    if (candidateCompanyIds.length) {
      const grouped = await db.userCompany.groupBy({
        by: ['companyId'],
        where: {
          companyId: { in: candidateCompanyIds },
          isActive: true,
          role: 'OWNER',
        },
        _count: { companyId: true },
        having: {
          companyId: { _count: { gt: 1 } },
        },
      });
      multiOwnerCompanyIds = grouped.map((g: any) => g.companyId);
    }

    if (multiOwnerCompanyIds.length === 0) {
      return {
        success: true,
        page,
        pageSize,
        total: 0,
        totalPages: 1,
        companies: [],
      };
    }
  }

  const whereOr: any[] = [];

  if (onlyNoUsers) {
    whereOr.push({ userCompanies: { none: { isActive: true } } });
  }

  if (onlyNoOwner) {
    whereOr.push({ userCompanies: { none: { isActive: true, role: 'OWNER' } } });
  }

  if (onlyMultiOwner) {
    whereOr.push({ id: { in: multiOwnerCompanyIds } });
  }

  const where: any = {
    AND: [companyBaseWhere, ...(whereOr.length ? [{ OR: whereOr }] : [])],
  };

  const [total, companies] = await Promise.all([
    db.company.count({ where }),
    db.company.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize,
      select: {
        id: true,
        name: true,
        edrpou: true,
        isActive: true,
        deletedAt: true,
        createdAt: true,
        updatedAt: true,
        userCompanies: {
          where: { isActive: true },
          select: {
            role: true,
            userId: true,
            user: { select: { id: true, email: true, fullName: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        _count: { select: { userCompanies: true } },
      },
    }),
  ]);

  const mapped = companies.map((c) => {
    const owners = c.userCompanies.filter((uc) => uc.role === 'OWNER');
    return {
      ...c,
      activeUsersCount: c._count.userCompanies,
      ownersCount: owners.length,
      owners,
    };
  });

  return {
    success: true,
    page,
    pageSize,
    total,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    companies: mapped,
  };
}

export async function adminAttachUserToCompany(params: {
  companyId: string;
  userEmail: string;
  role: CompanyRole;
  replaceOwner?: boolean;
}) {
  const admin = await currentAccessAdmin();
  if (!admin) return { error: 'Дія недоступна.' };

  const companyId = typeof params?.companyId === 'string' ? params.companyId.trim() : '';
  const userEmail = typeof params?.userEmail === 'string' ? params.userEmail.trim().toLowerCase() : '';
  const role = params?.role;
  const replaceOwner = role === 'OWNER' && params?.replaceOwner === true;

  if (!companyId || !userEmail || !['OWNER', 'MEMBER', 'VIEWER'].includes(role)) {
    return { error: 'Вкажи компанію, email користувача та роль.' };
  }
  if (isSharedDemoAccount(userEmail)) return { error: DEMO_ACCESS_ERROR };

  const result = await db.$transaction(async (tx) => {
    await lockDeclarationChanges(tx, companyId);
    const [company, user, owners] = await Promise.all([
      tx.company.findUnique({ where: { id: companyId }, select: { deletedAt: true } }),
      tx.user.findUnique({ where: { email: userEmail }, select: { id: true } }),
      tx.userCompany.findMany({ where: { companyId, isActive: true, role: 'OWNER' }, select: { userId: true } }),
    ]);
    if (!company || company.deletedAt) return { error: 'Компанію не знайдено або вона видалена' };
    if (!user) return { error: 'Користувача не знайдено' };

    const currentOwner = owners.some((owner) => owner.userId === user.id);
    if (role === 'OWNER' && owners.length && !replaceOwner && !currentOwner) {
      return { error: 'У компанії вже є власник. Для передачі прав обери «Замінити поточних власників».' };
    }
    if (role !== 'OWNER' && currentOwner && owners.length === 1) {
      return { error: 'Не можна змінити роль останнього власника компанії.' };
    }
    if (replaceOwner) {
      await tx.userCompany.updateMany({
        where: { companyId, isActive: true, role: 'OWNER', userId: { not: user.id } },
        data: { role: 'MEMBER' },
      });
    }
    await tx.userCompany.upsert({
      where: { userId_companyId: { userId: user.id, companyId } },
      update: { isActive: true, role },
      create: { userId: user.id, companyId, isActive: true, role },
    });
    await tx.operationLog.create({
      data: {
        operation: 'ADMIN_ATTACH_USER_TO_COMPANY', status: 'success',
        companyId, userId: admin.id, meta: { targetUserId: user.id, companyId, role, replaceOwner },
        finishedAt: new Date(),
      },
    });
    return { success: true };
  }, { isolationLevel: 'ReadCommitted' });

  if (result.success) {
    revalidatePath('/dashboard');
    revalidatePath('/dashboard/companies');
    revalidatePath('/dashboard/admin');
    revalidatePath('/dashboard/admin/companies');
  }
  return result;
}

export async function adminSoftDeleteCompany(params: { companyId: string }) {
  const session = await auth();

  if (!session?.user?.email) {
    return { error: 'Неавторизований доступ' };
  }

  if (session.user.email !== ADMIN_EMAIL) {
    return { error: 'Forbidden' };
  }

  const companyId = (params.companyId || '').trim();
  if (!companyId) return { error: 'companyId is required' };

  const result = await db.$transaction(async (tx) => {
    await lockDeclarationChanges(tx, companyId);
    const company = await tx.company.findUnique({ where: { id: companyId }, select: { deletedAt: true } });
    if (!company) return { error: 'Компанію не знайдено' };
    if (company.deletedAt) return { error: 'Компанія вже видалена' };
    await tx.company.update({
      where: { id: companyId },
      data: { deletedAt: new Date(), isActive: false },
    });

    await (tx as any).operationLog.create({
      data: {
        operation: 'ADMIN_SOFT_DELETE_COMPANY',
        status: 'success',
        companyId,
        userId: session.user.id || null,
        details: `Soft delete company id=${companyId}`,
        meta: { companyId },
        finishedAt: new Date(),
      },
    });
    return { success: true };
  }, { isolationLevel: 'ReadCommitted' });

  if (result.success) {
    revalidatePath('/dashboard/admin');
    revalidatePath('/dashboard/admin/companies');
  }
  return result;
}
