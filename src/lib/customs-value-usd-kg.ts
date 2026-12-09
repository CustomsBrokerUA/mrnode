/**
 * Customs value per net kilogram for one goods item. The exchange rate
 * must be for the declaration date and expressed in hryvnias per US dollar.
 * The XML mapper uses zero for an absent amount; do not present that as a price.
 */
export function getCustomsValueUsdPerKg(
    customsValueUah?: number | null,
    usdUahRate?: number | null,
    netWeightKg?: number | null,
): number | null {
    if (
        !isPositiveFinite(customsValueUah) ||
        !isPositiveFinite(usdUahRate) ||
        !isPositiveFinite(netWeightKg)
    ) {
        return null;
    }

    const result = customsValueUah / usdUahRate / netWeightKg;
    return isPositiveFinite(result) ? result : null;
}

function isPositiveFinite(value: number | null | undefined): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
