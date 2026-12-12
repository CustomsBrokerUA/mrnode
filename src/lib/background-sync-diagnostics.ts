export const backgroundSyncAttemptKinds = ['list', 'detail'] as const;
export const backgroundSyncAttemptResults = ['ok', 'rate-limit', 'transient', 'auth-denied', 'credential', 'invalid-response', 'request-rejected', 'request-format', 'request-messagebody-format', 'request-type-unsupported', 'rate-limit-provider-400', 'initiator-not-registered', 'unknown'] as const;

export type BackgroundSyncAttemptKind = typeof backgroundSyncAttemptKinds[number];
export type BackgroundSyncAttemptResult = typeof backgroundSyncAttemptResults[number];

export function isBackgroundSyncAttemptKind(value: unknown): value is BackgroundSyncAttemptKind {
    return backgroundSyncAttemptKinds.some(kind => kind === value);
}

export function isBackgroundSyncAttemptResult(value: unknown): value is BackgroundSyncAttemptResult {
    return backgroundSyncAttemptResults.some(result => result === value);
}

export const backgroundSyncOrigins = [
    'validation', 'credentials', 'company-access', 'http', 'network',
    'response-format', 'processing', 'scheduled-limit',
] as const;
export type BackgroundSyncOrigin = typeof backgroundSyncOrigins[number];

export const isBackgroundSyncOrigin = (value: unknown): value is BackgroundSyncOrigin =>
    backgroundSyncOrigins.some(origin => origin === value);

export function safeBackgroundSyncEvidence(failure?: { origin?: unknown; status?: unknown }) {
    const origin = isBackgroundSyncOrigin(failure?.origin) ? failure.origin : null;
    const status = failure?.status;
    return {
        origin,
        httpStatus: origin === 'http' && typeof status === 'number'
            && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null,
    };
}

export const syncOriginCopy: Record<BackgroundSyncOrigin, string> = {
    validation: 'Перевірка параметрів у MRNode',
    credentials: 'Підготовка облікових даних у MRNode',
    'company-access': 'Перевірка доступу до компанії в MRNode',
    http: 'Відповідь на запит до митниці',
    network: 'З’єднання з митницею',
    'response-format': 'Читання відповіді митниці',
    processing: 'Обробка даних у MRNode',
    'scheduled-limit': 'Пауза між запитами',
};

export const syncAttemptCopy: Record<BackgroundSyncAttemptResult, string> = {
    ok: 'Успішно',
    'rate-limit': 'Пауза через обмеження частоти запитів',
    transient: 'Тимчасовий збій під час синхронізації',
    'auth-denied': 'Митниця відхилила доступ',
    credential: 'MRNode не зміг використати збережений токен',
    'invalid-response': 'Не вдалося прочитати відповідь митниці',
    'initiator-not-registered': 'Митниця не знайшла ініціатора запиту в обліковій картці підприємства',
    'request-format': 'Митниця не прийняла формат запиту',
    'request-messagebody-format': 'Митниця не прийняла формат тіла запиту',
    'request-type-unsupported': 'Митниця не підтримує цей тип запиту',
    'rate-limit-provider-400': 'Пауза через обмеження частоти запитів',
    'request-rejected': 'Запит до митниці відхилено. Причину відмови не підтверджено',
    unknown: 'Не вдалося завершити перевірку. Причину не визначено',
};

/** Vetted provider wording, not stored response text. Never use for old ambiguous categories. */
export const customsProviderWording = {
    'initiator-not-registered': 'Указаний ініціатор запиту відсутній в обліковій картці указаного учасника ЗЕД',
    'request-messagebody-format': 'Unknown MessageBody format',
    'request-type-unsupported': 'Тип запиту =UA.SFS.REQ.60.1 не підтримується',
    'rate-limit-provider-400': 'TOO_MANY_REQUESTS',
} as const;

export function customsProviderWordingForAttempt(
    result: BackgroundSyncAttemptResult | null,
    evidence: { origin: BackgroundSyncOrigin | null; httpStatus: number | null },
): string | null {
    if (evidence.origin !== 'http' || evidence.httpStatus !== 400 || !result
        || !Object.hasOwn(customsProviderWording, result)) return null;
    return customsProviderWording[result as keyof typeof customsProviderWording];
}
