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

/** Use the Customs rate date when supplied; never infer it from the current day. */
export function getDeclarationRateDate(
    storedPayload: string | null | undefined,
    header: { currencyRateDateRaw?: string; rawDate?: string } | null | undefined,
): string | null {
    const firstDate = (...values: unknown[]) => {
        for (const value of values) {
            if (typeof value !== 'string') continue;
            const trimmed = value.trim();
            if (trimmed && trimmed !== '---') return trimmed;
        }
        return null;
    };

    let listRateDate: unknown;
    let listRegisteredDate: unknown;
    if (storedPayload?.trimStart().startsWith('{')) {
        try {
            const list = JSON.parse(storedPayload)?.data60_1;
            listRateDate = firstDate(list?.ccd?.ccd_22_date, list?.ccd_22_date);
            listRegisteredDate = firstDate(list?.ccd?.ccd_registered, list?.ccd_registered);
        } catch {
            // Detailed XML can still provide the date.
        }
    }
    return firstDate(listRateDate, header?.currencyRateDateRaw, header?.rawDate, listRegisteredDate);
}
