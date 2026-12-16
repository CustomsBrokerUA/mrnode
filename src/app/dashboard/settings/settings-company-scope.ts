export function resolveSettingsCompany<T extends { id: string }>(
    companies: readonly T[],
    requestedCompany: string | string[] | undefined,
): T | undefined {
    if (typeof requestedCompany === 'string') return companies.find(company => company.id === requestedCompany);
    if (requestedCompany !== undefined) return undefined;
    return companies.length === 1 ? companies[0] : undefined;
}
