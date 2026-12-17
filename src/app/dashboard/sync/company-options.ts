'use server';

import { auth } from '@/auth';
import { db } from '@/lib/db';

export async function getSyncCompanyOptions() {
    try {
        const user = (await auth())?.user;
        if (!user?.id) return [];
        const rows = await db.userCompany.findMany({
            where: { userId: user.id, isActive: true, company: { isActive: true, deletedAt: null } },
            select: { role: true, company: { select: { id: true, name: true, edrpou: true } } },
            orderBy: { company: { name: 'asc' } },
        });
        return rows.map(({ company, role }) => ({ ...company, role: user.email?.toLowerCase() === 'test@gmail.com' ? 'VIEWER' : role }));
    } catch {
        return [];
    }
}
