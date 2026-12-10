import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getArchiveFormPilotCompanyWhere } from '@/lib/archive-form-pilot';

export async function getOverviewCompany() {
    const scope = process.env.MRNODE_OVERVIEW_ROLLOUT_ENABLED === '1'
        ? {}
        : getArchiveFormPilotCompanyWhere();
    if (!scope) return null;

    const userId = (await auth())?.user?.id;
    if (!userId) return null;

    // Always read the current selection and membership from the database.
    // The overview is read-only, so viewers require no elevated role.
    return db.company.findFirst({
        where: {
            ...scope,
            isActive: true,
            deletedAt: null,
            activeUsers: { some: { id: userId } },
            userCompanies: { some: { userId, isActive: true } },
        },
        select: { id: true, syncSettings: true },
    });
}
