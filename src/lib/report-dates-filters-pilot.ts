import 'server-only';

// Reserved for callers that still use the legacy active-company scope.
export async function isReportDatesFiltersPilot(companyIds: string[]): Promise<boolean> {
    if (companyIds.length !== 1) return false;
    const { getArchiveFormContext } = await import('@/lib/archive-form-pilot-access');
    const pilot = await getArchiveFormContext();
    return pilot !== null && pilot.companyId === companyIds[0];
}

/** Call only after verifying the selected company IDs. The released archive
 * uses the same calendar for every explicit scope; the fallback keeps its pilot. */
export async function useFixedArchiveCalendar(
    hasDateOrPreview: boolean,
    explicitlyScoped: boolean,
    companyIds: string[],
): Promise<boolean> {
    if (!hasDateOrPreview) return false;
    return explicitlyScoped || await isReportDatesFiltersPilot(companyIds);
}
