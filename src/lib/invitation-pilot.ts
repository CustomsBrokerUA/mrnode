type PilotEnv = Record<string, string | undefined>;

export function getInvitationPilot(env: PilotEnv = process.env, now = new Date()) {
    if (env.MRNODE_INVITE_PILOT_ENABLED !== '1') return null;
    const companyId = env.MRNODE_INVITE_PILOT_COMPANY_ID?.trim();
    const email = env.MRNODE_INVITE_PILOT_EMAIL?.trim().toLowerCase();
    const until = env.MRNODE_INVITE_PILOT_UNTIL;
    if (!companyId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(companyId) ||
        !email || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) ||
        !until || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(until)) return null;
    const ends = new Date(until);
    if (!Number.isFinite(ends.getTime()) || ends <= now) return null;
    return { companyId, email, ends };
}

export function matchesInvitationPilot(companyId: string, email: string, env: PilotEnv = process.env, now = new Date()) {
    const pilot = getInvitationPilot(env, now);
    return pilot?.companyId === companyId && pilot.email === email.trim().toLowerCase() ? pilot : null;
}

export function isInvitationPilotRecipient(email: string | null | undefined, env: PilotEnv = process.env, now = new Date()) {
    return !!email && getInvitationPilot(env, now)?.email === email.trim().toLowerCase();
}

// Broad rollout is separate from the named pilot; disabled unless explicitly configured.
export function usesInvitationEmailVerification(companyId: string, email: string, env: PilotEnv = process.env, now = new Date()) {
    return env.MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED === '1' || !!matchesInvitationPilot(companyId, email, env, now);
}

// Unlike the company flow, ordinary registration has no company ID yet.
export function usesRegistrationEmailVerification(email: string, fromSecureInvite: boolean, env: PilotEnv = process.env, now = new Date()) {
    return env.MRNODE_REGISTRATION_EMAIL_VERIFICATION_ENABLED === '1' ||
        isInvitationPilotRecipient(email, env, now) ||
        (fromSecureInvite && env.MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED === '1');
}

type InvitationAuthRecord = { companyId: string; email: string; requiresEmailConfirmation: boolean; targetUserId?: string | null };

export function invitationAuthMode(invitation: InvitationAuthRecord, env: PilotEnv = process.env, now = new Date()) {
    const { companyId, email, requiresEmailConfirmation, targetUserId } = invitation;
    if (requiresEmailConfirmation) {
        return usesInvitationEmailVerification(companyId, email, env, now) ? 'code' : 'reissue';
    }
    if (matchesInvitationPilot(companyId, email, env, now)) return 'reissue';
    // An ordinary invitation already bound to an account preserves its existing workflow.
    // An unbound invitation is explicitly verified by the invited mailbox.
    return targetUserId ? 'account' : 'code';
}
