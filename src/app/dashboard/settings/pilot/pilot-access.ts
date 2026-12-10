const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isoUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const maxWindowMs = 24 * 60 * 60 * 1000;

export function settingsNavigationPilotScope(
    env: Record<string, string | undefined>,
    now = Date.now(),
) {
    const userId = env.MRNODE_SETTINGS_NAV_PILOT_USER_ID;
    const companyId = env.MRNODE_SETTINGS_NAV_PILOT_COMPANY_ID;
    const until = env.MRNODE_SETTINGS_NAV_PILOT_UNTIL;
    if (env.MRNODE_SETTINGS_NAV_PILOT !== '1' || !userId || !uuid.test(userId)
        || !companyId || !uuid.test(companyId) || !until || !isoUtc.test(until)) return null;
    const expiresAt = Date.parse(until);
    // Reject normalized impossible dates as well as missing, stale, or long windows.
    const canonical = Number.isFinite(expiresAt) && new Date(expiresAt).toISOString();
    if (!canonical || canonical !== (until.includes('.') ? until : until.replace(/Z$/, '.000Z'))
        || expiresAt <= now || expiresAt - now > maxWindowMs) return null;
    return { userId, companyId };
}
