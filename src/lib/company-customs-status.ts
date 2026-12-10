export type CompanyCustomsStatus = {
    state: 'not-configured' | 'configured' | 'attention' | 'inactive' | 'unavailable';
    lastSuccessfulAt: string | null;
};

export function projectCompanyCustomsStatus(input: {
    isActive: boolean;
    hasToken: boolean;
    backgroundAccessBlocked: boolean;
    backgroundCheckAt?: Date | null;
    manualSyncAt?: Date | null;
}): CompanyCustomsStatus {
    const dates = [input.backgroundCheckAt, input.manualSyncAt]
        .flatMap(date => date && Number.isFinite(date.getTime()) ? [date.getTime()] : []);
    const lastSuccessfulAt = dates.length ? new Date(Math.max(...dates)).toISOString() : null;
    return {
        state: !input.isActive ? 'inactive' : !input.hasToken ? 'not-configured'
            : input.backgroundAccessBlocked ? 'attention' : 'configured',
        lastSuccessfulAt,
    };
}
