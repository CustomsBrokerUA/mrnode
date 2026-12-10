// Deployment policy is evaluated on the server; no secret values are used.
export function isTokenBasedBackgroundSync(): boolean {
    return process.env.MRNODE_BACKGROUND_SYNC_ENABLED === '1'
        && process.env.MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN === '1';
}

export const AUTOMATIC_SYNC_ONLY_ERROR = 'Декларації оновлюються автоматично. Перевірте стан синхронізації.';
