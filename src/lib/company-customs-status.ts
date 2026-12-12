export type CompanyCustomsStatus = {
    state: 'not-configured' | 'configured' | 'confirmed' | 'denied' | 'attention' | 'inactive' | 'unavailable';
    lastSuccessfulAt: string | null;
};

export function projectCompanyCustomsStatus(input: {
    isActive: boolean;
    hasToken: boolean;
    backgroundAccessBlocked: boolean;
    backgroundCheckAt?: Date | null;
    evidence?: 'confirmed' | 'denied';
}): CompanyCustomsStatus {
    const check = input.backgroundCheckAt;
    const lastSuccessfulAt = check && Number.isFinite(check.getTime()) ? check.toISOString() : null;
    return {
        state: !input.isActive ? 'inactive' : !input.hasToken ? 'not-configured'
            : input.evidence === 'denied' ? 'denied' : input.backgroundAccessBlocked ? 'attention'
            : input.evidence === 'confirmed' && lastSuccessfulAt ? 'confirmed' : 'configured',
        lastSuccessfulAt,
    };
}
