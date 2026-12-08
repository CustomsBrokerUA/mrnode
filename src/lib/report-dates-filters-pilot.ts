import 'server-only';

// These fixes are limited to the existing, expiring single-company pilot.
export async function isReportDatesFiltersPilot(companyIds: string[]): Promise<boolean> {
    if (companyIds.length !== 1) return false;
    const { getArchiveFormPilotContext } = await import('@/lib/archive-form-pilot-access');
    const pilot = await getArchiveFormPilotContext();
    return pilot !== null && pilot.companyId === companyIds[0];
}
