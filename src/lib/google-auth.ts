import 'server-only';
import { AsyncLocalStorage } from "node:async_hooks";
import type { Adapter, AdapterUser } from "next-auth/adapters";
import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import { googleAuthConfig, readGoogleProfile, isMemberFlow, eligibleGoogleUser, isGoogleAdminAccount, canRegisterWithGoogle, GOOGLE_ADMIN_EMAIL, DEMO_EMAIL, type GooglePilot } from "./google-auth-policy";
import { googleDigest, type GoogleIntent } from "./google-auth-intent";
import { readPilotAuthInvite } from "./invitation-pilot-auth";

export const googleIntentContext = new AsyncLocalStorage<GoogleIntent>();
const identityUser = { id: true, email: true, fullName: true, sessionVersion: true, recoveryLockedAt: true } as const;
type IdentityUser = { id: string; email: string; fullName: string | null; sessionVersion: number; recoveryLockedAt: Date | null };
function adapterUser(user: IdentityUser | null): AdapterUser | null {
    return user && user.recoveryLockedAt == null ? { id: user.id, email: user.email, name: user.fullName, emailVerified: null, sessionVersion: user.sessionVersion } : null;
}

// Google account creation and binding happen atomically in the policy below.
// Block native adapter fallbacks, and never keep Google access/refresh/ID tokens.
export function googleAuthAdapter(base: Adapter): Adapter {
    return {
        ...base,
        getUser: async (id) => adapterUser(await db.user.findUnique({ where: { id }, select: identityUser })),
        getUserByAccount: async ({ provider, providerAccountId }) => {
            if (provider !== "google") return null;
            const row = await db.googleIdentity.findUnique({ where: { subject: providerAccountId }, select: { user: { select: identityUser } } });
            return adapterUser(row?.user ?? null);
        },
        getUserByEmail: async (email) => adapterUser(await db.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: identityUser })),
        createUser: async () => { throw new Error("Explicit Google registration required"); },
        linkAccount: async () => { throw new Error("Explicit Google linking required"); },
    };
}
type Result = { ok: true } | { ok: false; code: "failed" | "existing" | "unlinked" | "conflict" | "invite" | "email-mismatch" };
const deny = (code: Extract<Result, { ok: false }>["code"] = "failed"): Result => ({ ok: false, code });
const done: Result = { ok: true };

async function permittedInvitation(token: string | undefined, email: string) {
    if (!token) return true;
    if (!(await readPilotAuthInvite(token))) return false;
    const row = await db.companyInvitation.findUnique({ where: { token }, select: { email: true } });
    return row?.email.toLowerCase() === email.toLowerCase();
}

export async function applyGoogleIdentity(intent: GoogleIntent, profileData: unknown, accountSubject: string,
    activeUserId: string | undefined, pilotEmail: string | undefined, adminPilotUserId?: string,
    publicLaunch?: Pick<GooglePilot, "publicLogin" | "publicRegistration" | "adminOwnerLogin">): Promise<Result> {
    const scope: GooglePilot = { ...publicLaunch, pilotEmail, adminPilotUserId };
    const profile = readGoogleProfile(profileData);
    if (!profile || profile.sub !== accountSubject) return deny();
    if (intent.mode === "register" && !canRegisterWithGoogle(scope)) return deny();
    const approvedAdminProfile = profile.authoritative && profile.email === GOOGLE_ADMIN_EMAIL && !intent.invite;
    if (isMemberFlow(intent.mode)) {
        if (!activeUserId || activeUserId !== intent.userId || intent.version === undefined) return deny();
    } else if (activeUserId) {
        // Login/registration never silently switch or link the current account.
        return deny();
    }

    try {
        const profileIdentity = await db.googleIdentity.findUnique({
            where: { subject: profile.sub },
            include: { user: { select: { ...identityUser, role: true } } },
        });

        if (intent.mode === "link") {
            if (!intent.credential || !activeUserId) return deny();
            if (profileIdentity && profileIdentity.userId !== activeUserId) return deny("conflict");
            return await db.$transaction(async (tx) => {
                const user = await tx.user.findUnique({ where: { id: activeUserId },
                    select: { id: true, email: true, role: true, sessionVersion: true, passwordHash: true, recoveryLockedAt: true } });
                if (!user?.passwordHash || user.recoveryLockedAt != null || !eligibleGoogleUser(user, scope) || user.sessionVersion !== intent.version ||
                    googleDigest(user.passwordHash) !== intent.credential) return deny();
                if (isGoogleAdminAccount(user) && (!approvedAdminProfile || scope.adminOwnerLogin)) return deny();
                if (!isGoogleAdminAccount(user) && scope.publicLogin &&
                    (!profile.authoritative || profile.email !== user.email.toLowerCase())) return deny("email-mismatch");
                const currentLink = await tx.googleIdentity.findUnique({ where: { userId: user.id }, select: { subject: true } });
                if (currentLink) return currentLink.subject === profile.sub ? done : deny("conflict");
                // Match the confirmed local credential while taking the row lock.
                const locked = await tx.user.updateMany({
                    where: { id: user.id, passwordHash: user.passwordHash, sessionVersion: user.sessionVersion, recoveryLockedAt:null },
                    data: { sessionVersion: { increment: 0 } },
                });
                if (!locked.count) return deny();
                await tx.googleIdentity.create({ data: { subject: profile.sub, userId: user.id } });
                return done;
            });
        }

        if (intent.mode === "password") {
            if (!intent.newPasswordHash || !profileIdentity || profileIdentity.user.recoveryLockedAt != null || profileIdentity.userId !== activeUserId ||
                !eligibleGoogleUser(profileIdentity.user, scope) || isGoogleAdminAccount(profileIdentity.user)) return deny();
            const saved = await db.user.updateMany({
                where: { id: profileIdentity.userId, sessionVersion: intent.version, passwordHash: null, recoveryLockedAt:null,
                    googleIdentity: { is: { subject: profile.sub } } },
                data: { passwordHash: intent.newPasswordHash },
            });
            return saved.count ? done : deny();
        }

        if (profileIdentity) {
            const user = profileIdentity.user;
            if (user.recoveryLockedAt != null || !eligibleGoogleUser(user, scope)) return deny();
            if (isGoogleAdminAccount(user) && (!approvedAdminProfile || intent.mode !== "login" ||
                (scope.adminOwnerLogin && profile.email !== user.email.toLowerCase()))) return deny();
            return await permittedInvitation(intent.invite, user.email) ? done : deny("invite");
        }
        if (profile.email === GOOGLE_ADMIN_EMAIL || profile.email === DEMO_EMAIL ||
            (!scope.publicLogin && profile.email !== pilotEmail)) return deny();
        const found = await db.user.findFirst({ where: { email: { equals: profile.email, mode: "insensitive" } }, select: { id: true } });
        if (found) return deny("existing");
        if (intent.mode !== "register" || !profile.authoritative) return deny("unlinked");
        if (!(await permittedInvitation(intent.invite, profile.email))) return deny("invite");
        // Unique subject + unique MRNode account: no partially created user on conflict.
        await db.user.create({ data: {
            email: profile.email,
            fullName: profile.name || null,
            passwordHash: null,
            googleIdentity: { create: { subject: profile.sub, canRecoverByEmail: scope.publicRegistration === true } },
        } });
        return done;
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return deny("conflict");
        // Do not attach Google profile data or query values to logs.
        return deny();
    }
}

export async function currentGoogleAccount(userId: string) {
    const user = await db.user.findUnique({
        where: { id: userId },
        select: { id: true, email: true, role: true, passwordHash: true, googleIdentity: { select: { userId: true } }, sessionVersion: true, recoveryLockedAt:true },
    });
    return user;
}

export function googleSettingsCapabilities(
    user: Awaited<ReturnType<typeof currentGoogleAccount>>,
    config: ReturnType<typeof googleAuthConfig>,
) {
    return { enabled: !!config && !!user && user.recoveryLockedAt == null && eligibleGoogleUser(user, config),
        linked: !!user?.googleIdentity, hasPassword: user?.passwordHash != null };
}

export async function googleSettings(userId: string) {
    const config = googleAuthConfig();
    return googleSettingsCapabilities(await currentGoogleAccount(userId), config);
}
