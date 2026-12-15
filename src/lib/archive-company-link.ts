const archivePath = '/dashboard/archive';
const companyIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const maxCompanies = 100;

export function archiveCompanyHref(companyIds: readonly string[]) {
    const params = new URLSearchParams();
    for (const id of new Set(companyIds)) params.append('company', id);
    return params.size ? `${archivePath}?${params}` : archivePath;
}

/** undefined = ordinary archive; null = a malformed explicit selection. */
export function readArchiveCompanyLink(value?: string | string[]): string[] | null | undefined {
    if (value === undefined) return undefined;
    const values = typeof value === 'string' ? [value] : value;
    if (!values.length || values.length > maxCompanies || !values.every(id => companyIdPattern.test(id))) return null;
    return [...new Set(values)];
}
