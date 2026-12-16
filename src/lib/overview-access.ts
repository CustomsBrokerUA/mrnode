import 'server-only';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getArchiveFormPilotCompanyWhere } from '@/lib/archive-form-pilot';

export async function getOverviewScope(selection?: unknown, expectedContext?: unknown) {
    const rollout = process.env.MRNODE_OVERVIEW_ROLLOUT_ENABLED === '1';
    const pilotScope = rollout ? null : getArchiveFormPilotCompanyWhere();
    if (!rollout && !pilotScope) return null;
    const user = (await auth())?.user;
    if (!user?.id || !user.email) return null;
    if (selection !== undefined && (!Array.isArray(selection) || selection.length < 1 || selection.length > 500 ||
        selection.some(id => typeof id !== 'string' || !id || id.length > 128 || id.trim() !== id) ||
        new Set(selection).size !== selection.length || typeof expectedContext !== 'string')) return null;
    if (rollout && expectedContext !== undefined && expectedContext !== user.id) return null;

    const membership = { isActive: true, deletedAt: null, userCompanies: { some: { userId: user.id, isActive: true } } };
    const selected = selection as string[] | undefined;
    const fields = { id: true, name: true, syncSettings: !rollout } as const;
    const matches = rollout ? await db.company.findMany({
        where: {...membership, ...(selected ? {id: {in: selected}} : {})},
        select: fields,
        orderBy: [{name: 'asc'}, {id: 'asc'}],
        take: selected ? undefined : 2,
    }) : await db.company.findMany({
        where: {...pilotScope, ...membership, activeUsers: {some: {id: user.id}}},
        select: fields,
        take: 1,
    });
    const legacyCompanyId = rollout ? null : matches[0]?.id;
    if (!rollout && (!legacyCompanyId || (expectedContext !== undefined && expectedContext !== legacyCompanyId) ||
        (selected && (selected.length !== 1 || selected[0] !== legacyCompanyId)))) return null;
    if (selected && matches.length !== selected.length) return null;

    const companies = selected || matches.length === 1 ? matches : [];
    // The released overview excludes EE, regardless of legacy company settings.
    const showEeDeclarations = !rollout &&
        (companies[0]?.syncSettings as { showEeDeclarations?: boolean } | null)?.showEeDeclarations === true;
    return {
        companyIds: companies.map(c => c.id).sort(),
        contextId: rollout ? user.id : legacyCompanyId!,
        legacyCompanyId: legacyCompanyId ?? null,
        userId: user.id,
        email: user.email,
        showEeDeclarations,
        companies: companies.map(({id,name}) => ({id,name})),
        hasMultipleCompanies: !selected && matches.length > 1,
        rollout,
    };
}
