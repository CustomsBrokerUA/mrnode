'use server';

import { auth } from '@/auth';
import { db } from '@/lib/db';

export async function getSyncCompanyOptions() {
    try {
        const user = (await auth())?.user;
        if (!user?.id) return [];
        const rows = await db.userCompany.findMany({
            where: { userId: user.id, isActive: true, company: { isActive: true, deletedAt: null } },
            select: { company: { select: { id: true, name: true, edrpou: true } } },
            orderBy: { company: { name: 'asc' } },
        });
        return rows.map(({ company }) => company);
    } catch {
        return [];
    }
}
