import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getArchiveFormPilotCompanyWhere } from '@/lib/archive-form-pilot';

export async function getArchiveFormPilotContext() {
    const scope = getArchiveFormPilotCompanyWhere();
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
