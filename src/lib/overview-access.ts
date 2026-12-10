import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getArchiveFormPilotCompanyWhere } from '@/lib/archive-form-pilot';

export async function getOverviewScope(selection?: unknown, expectedActive?: unknown) {
    const rollout = process.env.MRNODE_OVERVIEW_ROLLOUT_ENABLED === '1';
    const rolloutScope = rollout ? {} : getArchiveFormPilotCompanyWhere();
    if (!rolloutScope) return null;
    const user = (await auth())?.user;
    if (!user?.id || !user.email) return null;
    if (selection !== undefined && (!Array.isArray(selection) || selection.length < 1 || selection.length > 500 ||
        selection.some(id => typeof id !== 'string' || !id || id.length > 128 || id.trim() !== id) ||
        new Set(selection).size !== selection.length || typeof expectedActive !== 'string')) return null;

    const membership = { isActive: true, deletedAt: null, userCompanies: { some: { userId: user.id, isActive: true } } };
    const active = await db.company.findFirst({
        where: { ...rolloutScope, ...membership, activeUsers: { some: { id: user.id } } },
        select: { id: true, name: true, syncSettings: true },
    });
    if (!active || (expectedActive !== undefined && expectedActive !== active.id)) return null;
    const companyIds = selection === undefined ? [active.id] : [...(selection as string[])].sort();
    if (!rollout && (companyIds.length !== 1 || companyIds[0] !== active.id)) return null;

    const companies = companyIds.length === 1 && companyIds[0] === active.id ? [active] :
        await db.company.findMany({
            where: { ...membership, id: { in: companyIds } }, select: { id: true, name: true },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
        });
    // Don't silently replace a stale or unauthorized selection with active or an allowed subset.
    if (companies.length !== companyIds.length) return null;
    const settings = active.syncSettings as { showEeDeclarations?: boolean } | null;
    return { companyIds, activeCompanyId: active.id, userId: user.id, email: user.email,
        showEeDeclarations: settings?.showEeDeclarations === true,
        companies: companies.map(({id,name}) => ({id,name})), rollout };
}
