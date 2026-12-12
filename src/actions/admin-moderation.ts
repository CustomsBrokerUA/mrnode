'use server';

import { detachLocalAliasesForWholeCompany } from '@/lib/local-alias-mutation-guard';
import { createHmac, timingSafeEqual } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { lockDeclarationChanges } from '@/lib/deleted-declarations';

const ADMIN = 'andrii@brokerua.com';
const DEMO = 'test@gmail.com';
type Target = { kind: 'company' | 'user'; id: string };
const valid = (t: Target) => t && ['company', 'user'].includes(t.kind) &&
    typeof t.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(t.id);

async function getAdmin() {
    const user = (await auth())?.user;
    if (!user?.id || user.email !== ADMIN) return null;
    return db.user.findFirst({
        where: { id: user.id, email: ADMIN },
        select: { id: true, passwordHash: true, sessionVersion: true },
    });
}

async function readImpact(tx: Prisma.TransactionClient, target: Target) {
    if (target.kind === 'company') {
        const company = await tx.company.findUnique({ where: { id: target.id }, select: {
            id: true, name: true, edrpou: true, deletedAt: true, isActive: true,
            userCompanies: { select: { user: { select: { email: true } }, userId: true, role: true, isActive: true }, orderBy: { userId: 'asc' } },
            _count: { select: { declarations: true, invitations: true, deletedDeclarations: true } },
        } });
        if (!company) return null;
        const now = new Date();
        const [legacy, background, restore] = await Promise.all([
            tx.syncJob.count({ where: { companyId: company.id, status: 'processing' } }),
            tx.backgroundSyncGate.count({ where: { activeCompanyId: company.id, leaseUntil: { gt: now } } }),
            tx.declarationRestoreJob.count({ where: { companyId: company.id, leaseUntil: { gt: now } } }),
        ]);
        const running = legacy || background || restore;
        const blocked = company.userCompanies.some(m => m.user.email === DEMO)
            ? 'Демонстраційну компанію не можна видалити.'
            : !company.deletedAt || company.isActive
                ? 'Спочатку перемісти компанію у видалені, щоб зупинити її синхронізацію.'
                : running ? 'Є незавершена синхронізація. Спочатку дочекайся її завершення.' : null;
        return {
            label: company.name, confirmation: company.edrpou, blocked, companies: [],
            counts: { declarations: company._count.declarations, deletedDeclarations: company._count.deletedDeclarations,
                memberships: company.userCompanies.length, invitations: company._count.invitations },
            stamp: [company.deletedAt, company.isActive, company.userCompanies.map(m => [m.userId, m.role, m.isActive])],
        };
    }
    const user = await tx.user.findUnique({ where: { id: target.id }, select: {
        email: true, role: true,
        companies: { orderBy: { companyId: 'asc' }, select: { companyId: true, role: true, isActive: true, company: { select: {
            name: true, deletedAt: true,
            userCompanies: { where: { role: 'OWNER', isActive: true, userId: { not: target.id } }, select: { userId: true }, orderBy: { userId: 'asc' } },
        } } } },
    } });
    if (!user) return null;
    const companies = user.companies.map(m => ({ name: m.company.name, role: m.role,
        lastOwner: m.role === 'OWNER' && !m.company.userCompanies.length }));
    const blocked = user.email === ADMIN || user.role === 'ADMIN' || user.email === DEMO
        ? 'Адміністративні та демонстраційні акаунти захищені від видалення.'
        : companies.some(m => m.lastOwner)
            ? 'Акаунт є останнім власником компанії. Спочатку признач іншого власника або окремо видали компанію, якщо її архів більше не потрібен.'
            : null;
    return {
        label: user.email, confirmation: user.email, blocked, companies,
        counts: { declarations: 0, deletedDeclarations: 0, memberships: companies.length, invitations: 0 },
        stamp: user.companies.map(m => [m.companyId, m.role, m.isActive, m.company.deletedAt, m.company.userCompanies.map(o => o.userId)]),
    };
}

function sign(secret: string, actor: string, target: Target, expires: number, impact: NonNullable<Awaited<ReturnType<typeof readImpact>>>) {
    return createHmac('sha256', secret)
        .update(JSON.stringify(['mrnode-admin-delete-v1', actor, target.kind, target.id, expires, impact]))
        .digest('hex');
}

export async function previewAdminDeletion(target: Target) {
    const admin = await getAdmin();
    if (!admin || !valid(target)) return { error: 'Дія недоступна.' };
    const secret = process.env.AUTH_SECRET;
    if (!secret || secret.length < 32) return { error: 'Захист підтвердження видалення не налаштовано.' };
    const impact = await db.$transaction(tx => readImpact(tx, target), { isolationLevel: 'RepeatableRead' });
    if (!impact) return { error: 'Запис не знайдено.' };
    const expires = Date.now() + 5 * 60_000;
    const { stamp: _stamp, ...visible } = impact;
    return { impact: visible, expires, proof: sign(secret, admin.id, target, expires, impact) };
}

export async function executeAdminDeletion(target: Target, request: {
    expires: number; proof: string; confirmation: string; password: string;
}) {
    const admin = await getAdmin();
    if (!admin || !valid(target)) return { error: 'Дія недоступна.' };
    const secret = process.env.AUTH_SECRET;
    if (!secret || secret.length < 32 || !request || !Number.isSafeInteger(request.expires) ||
        request.expires <= Date.now() || typeof request.proof !== 'string' || !/^[a-f0-9]{64}$/.test(request.proof) ||
        typeof request.confirmation !== 'string' || request.confirmation.length > 320) {
        return { error: 'Відкрий попередній перегляд знову.' };
    }
    if (typeof request.password !== 'string' || !request.password || request.password.length > 128 ||
        !admin.passwordHash || !(await bcrypt.compare(request.password, admin.passwordHash))) {
        return { error: 'Потрібен чинний пароль твого акаунта MRNode.' };
    }
    try {
        const result = await db.$transaction(async tx => {
            if (target.kind === 'company') await lockDeclarationChanges(tx, target.id);
            const actor = await tx.user.count({ where: { id: admin.id, email: ADMIN, sessionVersion: admin.sessionVersion } });
            if (!actor || request.expires <= Date.now()) return { error: 'Відкрий попередній перегляд знову.' };
            const impact = await readImpact(tx, target);
            if (!impact || !timingSafeEqual(Buffer.from(request.proof, 'hex'),
                Buffer.from(sign(secret, admin.id, target, request.expires, impact), 'hex'))) {
                return { error: 'Дані змінилися. Відкрий попередній перегляд знову.' };
            }
            if (impact.blocked) return { error: impact.blocked };
            if (request.confirmation.trim() !== impact.confirmation) return { error: 'Підтвердження не збігається.' };
            if (target.kind === 'company') {
                await detachLocalAliasesForWholeCompany(tx, target.id);
                await tx.declaration.deleteMany({ where: { companyId: target.id } });
                await tx.notification.deleteMany({ where: { data: { path: ['companyId'], equals: target.id } } });
                await tx.company.delete({ where: { id: target.id } });
            } else {
                await tx.registrationChallenge.deleteMany({ where: { email: impact.confirmation } });
                await tx.user.delete({ where: { id: target.id } });
            }
            await tx.operationLog.create({ data: {
                operation: target.kind === 'company' ? 'ADMIN_PURGE_COMPANY' : 'ADMIN_DELETE_USER',
                status: 'success', userId: admin.id, finishedAt: new Date(),
                meta: { targetId: target.id, ...impact.counts },
            } });
            return { success: true };
        }, { isolationLevel: 'Serializable', timeout: 15_000 });
        if (result.success) revalidatePath('/dashboard', 'layout');
        return result;
    } catch {
        return { error: 'Не вдалося підтвердити завершення. Онови список перед повторною спробою.' };
    }
}
