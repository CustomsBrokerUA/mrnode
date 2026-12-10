export type CompanyCustomsStatus = {
    state: 'not-configured' | 'configured' | 'attention' | 'inactive' | 'unavailable';
    lastSuccessfulAt: string | null;
};

export function projectCompanyCustomsStatus(input: {
    isActive: boolean;
    hasToken: boolean;
    backgroundAccessBlocked: boolean;
    backgroundCheckAt?: Date | null;
}): CompanyCustomsStatus {
    const check = input.backgroundCheckAt;
    const lastSuccessfulAt = check && Number.isFinite(check.getTime()) ? check.toISOString() : null;
    return {
        state: !input.isActive ? 'inactive' : !input.hasToken ? 'not-configured'
            : input.backgroundAccessBlocked ? 'attention' : 'configured',
        lastSuccessfulAt,
    };
}
