import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getArchiveFormCompanyWhere, getArchiveFormPilotCompanyWhere, isArchiveFormRolloutEnabled } from '@/lib/archive-form-pilot';

export function getArchiveFormPilotContext() {
    return getScopedArchiveCompany(getArchiveFormPilotCompanyWhere());
}

export function getArchiveFormContext() {
    return getScopedArchiveCompany(getArchiveFormCompanyWhere());
}

async function getScopedArchiveCompany(scope: ReturnType<typeof getArchiveFormCompanyWhere>) {
    if (!scope) return null;
    const email = (await auth())?.user?.email;
    if (!email) return null;

    // Read-only verification using DB active company and active membership, not a
    // client-provided company ID or a potentially stale session activeCompanyId.
    const companyWhere = {
        ...scope,
        userCompanies: { some: { isActive: true, user: { email } } },
        activeUsers: { some: { email } },
    };
    const company = await db.company.findFirst({ where: companyWhere, select: { id: true } });
    return company ? { companyId: company.id, companyWhere } : null;
}

// A globally released form is tied to the declaration's company, not to the
// dashboard selector. Do not extend the historical company-bound pilot.
export async function getArchiveDeclarationFormAccess(companyId: string): Promise<'enabled' | 'legacy' | 'denied'> {
    if (!isArchiveFormRolloutEnabled()) {
        return (await getArchiveFormPilotContext())?.companyId === companyId ? 'enabled' : 'legacy';
    }
    const email = (await auth())?.user?.email;
    if (!email || !companyId) return 'denied';
    const company = await db.company.findFirst({
        where: {
            id: companyId, deletedAt: null,
            userCompanies: { some: { isActive: true, user: { email } } },
        },
        select: { isActive: true },
    });
    if (!company) return 'denied';
    return company.isActive ? 'enabled' : 'legacy';
}
