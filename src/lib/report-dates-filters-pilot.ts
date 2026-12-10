import 'server-only';

// Calendar and export preview follow the same active-company archive scope.
export async function isReportDatesFiltersPilot(companyIds: string[]): Promise<boolean> {
    if (companyIds.length !== 1) return false;
    const { getArchiveFormContext } = await import('@/lib/archive-form-pilot-access');
    const pilot = await getArchiveFormContext();
    return pilot !== null && pilot.companyId === companyIds[0];
}
