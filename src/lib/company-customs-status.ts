export type CompanyCustomsStatus = {
    state: 'not-configured' | 'configured' | 'confirmed' | 'denied' | 'initiator-not-registered' | 'attention' | 'inactive' | 'unavailable';
    lastSuccessfulAt: string | null;
};

export function projectCompanyCustomsStatus(input: {
    isActive: boolean;
    hasToken: boolean;
    backgroundAccessBlocked: boolean;
    backgroundCheckAt?: Date | null;
    evidence?: 'confirmed' | 'denied' | 'initiator-not-registered';
}): CompanyCustomsStatus {
    const check = input.backgroundCheckAt;
    const lastSuccessfulAt = check && Number.isFinite(check.getTime()) ? check.toISOString() : null;
    return {
        state: !input.isActive ? 'inactive' : !input.hasToken ? 'not-configured'
            : input.evidence === 'denied' || input.evidence === 'initiator-not-registered' ? input.evidence
            : input.backgroundAccessBlocked ? 'attention'
            : input.evidence === 'confirmed' && lastSuccessfulAt ? 'confirmed' : 'configured',
        lastSuccessfulAt,
    };
}
