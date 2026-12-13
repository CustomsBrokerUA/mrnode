'use server';

import { revalidatePath } from 'next/cache';
import { currentAccessAdmin } from '@/lib/admin-company-access';
import { db } from '@/lib/db';
import { lockDeclarationChanges } from '@/lib/deleted-declarations';

type Result = { success: true } | { error: string };

export async function adminSetBackgroundSyncPaused(companyId: string, paused: boolean): Promise<Result> {
    const admin = await currentAccessAdmin();
    if (!admin) return { error: 'Дія доступна лише адміністратору.' };
    if (typeof companyId !== 'string' || !companyId.trim() || companyId.length > 128 || typeof paused !== 'boolean') {
        return { error: 'Некоректна дія.' };
    }

    const result = await db.$transaction(async (tx): Promise<Result> => {
        await lockDeclarationChanges(tx, companyId);
        const row = await tx.backgroundSyncState.findFirst({
            where: { companyId, company: { isActive: true, deletedAt: null } },
            select: { pausedAt: true },
        });
        if (!row) return { error: 'Не знайдено активної компанії зі станом автосинхронізації.' };
        if (Boolean(row.pausedAt) === paused) return { success: true };
        const now = new Date();
        await tx.backgroundSyncState.update({ where: { companyId }, data: { pausedAt: paused ? now : null } });
        // Resume dormant work, without overriding a deferred retry or Customs access error.
        if (!paused) await tx.backgroundSyncState.updateMany({
            where: { companyId, blockedReason: null, nextRunAt: null }, data: { nextRunAt: now },
        });
        await tx.operationLog.create({ data: {
            operation: paused ? 'ADMIN_PAUSE_BACKGROUND_SYNC' : 'ADMIN_RESUME_BACKGROUND_SYNC',
            status: 'success', companyId, userId: admin.id, finishedAt: now,
        } });
        return { success: true };
    }, { isolationLevel: 'ReadCommitted' });

    if ('success' in result) revalidatePath('/dashboard/admin/sync');
    return result;
}
