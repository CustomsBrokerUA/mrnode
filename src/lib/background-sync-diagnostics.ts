export const backgroundSyncAttemptKinds = ['list', 'detail'] as const;
export const backgroundSyncAttemptResults = ['ok', 'rate-limit', 'transient', 'auth-denied', 'credential', 'invalid-response', 'unknown'] as const;

export type BackgroundSyncAttemptKind = typeof backgroundSyncAttemptKinds[number];
export type BackgroundSyncAttemptResult = typeof backgroundSyncAttemptResults[number];

export function isBackgroundSyncAttemptKind(value: unknown): value is BackgroundSyncAttemptKind {
    return backgroundSyncAttemptKinds.some(kind => kind === value);
}

export function isBackgroundSyncAttemptResult(value: unknown): value is BackgroundSyncAttemptResult {
    return backgroundSyncAttemptResults.some(result => result === value);
}
