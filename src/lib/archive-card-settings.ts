export const DEFAULT_STATS_SETTINGS = {
    total: true,
    customsValue: true,
    invoiceValue: true,
    totalItems: true,
    topConsignors: false,
    topConsignees: false,
    topRepresentatives: false,
    topCarriers: false,
    topBanks: false,
    topContractHolders: true,
    topHSCodes: true,
    topDeclarationTypes: true,
    topCustomsOffices: true,
};

export type ArchiveCardSettings = Record<string, boolean>;

/** Only the card switches the UI supports, never arbitrary object keys. */
export function readArchiveCardSettings(input: unknown): ArchiveCardSettings | null {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const values = input as Record<string, unknown>;
    const keys = Object.keys(DEFAULT_STATS_SETTINGS);
    if (Object.keys(values).length !== keys.length) return null;
    const result: ArchiveCardSettings = {};
    for (const key of keys) {
        if (!Object.hasOwn(values, key) || typeof values[key] !== 'boolean') return null;
        result[key] = values[key];
    }
    return result;
}
