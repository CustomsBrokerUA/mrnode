const syncPath = '/dashboard/sync';
const companyIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;

export function syncCompanyHref(companyId?: string) {
    return companyId ? `${syncPath}?company=${encodeURIComponent(companyId)}` : syncPath;
}

/** undefined = generic page; null = invalid explicit target (never fall back). */
export function readSyncCompanyLink(values: readonly string[]): string | null | undefined {
    if (!values.length) return undefined;
    return values.length === 1 && companyIdPattern.test(values[0]) ? values[0] : null;
}
