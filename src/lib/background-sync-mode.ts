// Deployment policy is evaluated on the server; no secret values are used.
export function isTokenBasedBackgroundSync(): boolean {
    return process.env.MRNODE_BACKGROUND_SYNC_ENABLED === '1'
        && process.env.MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN === '1';
}

// Opt-in for hosts that sleep between genuine user visits. The default
// always-on worker is unchanged. A misconfigured flag must not start it.
export function isOnlineOnlyBackgroundSync(): boolean {
    return process.env.MRNODE_BACKGROUND_SYNC_ONLINE_ONLY === '1';
}

export const AUTOMATIC_SYNC_ONLY_ERROR = 'Декларації оновлюються автоматично. Перевірте стан синхронізації.';
