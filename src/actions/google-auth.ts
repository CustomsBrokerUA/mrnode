"use server";

import { auth, signIn } from "@/auth";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import bcrypt from "bcryptjs";
import { currentGoogleAccount } from "@/lib/google-auth";
import { googleDigest, writeGoogleIntent, type GoogleIntent } from "@/lib/google-auth-intent";
import { GOOGLE_ADMIN_CUSTOM_ORIGIN, GOOGLE_AUTH_URL, GOOGLE_CALLBACK_PATH, GOOGLE_FINISH_PATH, googleAuthConfig, googleErrorPath, googleModeSchema,
    eligibleGoogleUser, isGoogleAdminAccount, canRegisterWithGoogle, isMemberFlow, type GoogleMode } from "@/lib/google-auth-policy";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";

const stageGoogle = () => process.env.RENDER_EXTERNAL_URL === "https://mrnode-google-pilot.onrender.com" && process.env.MRNODE_GOOGLE_RECOVERY_E2E === "1";

function readPassword(value: FormDataEntryValue | null) {
    return typeof value === "string" && value.length >= 6 && Buffer.byteLength(value) <= 72 ? value : null;
}

async function authorizationUrl(data: FormData): Promise<{ url?: string; mode?: GoogleMode; code?: string }> {
    const config = googleAuthConfig();
    const parsed = googleModeSchema.safeParse(data.get("mode"));
    if (!config || !parsed.success) return { code: "failed" };
    const mode = parsed.data;
    if (mode === "register" && !canRegisterWithGoogle(config)) return { mode, code: "failed" };
    if (!config.publicLogin && config.adminPilotUserId && (data.get("invite") || (mode !== "login" && mode !== "link"))) return { mode, code: "failed" };
    if ((config.publicLogin || config.adminPilotUserId) && config.origin === GOOGLE_ADMIN_CUSTOM_ORIGIN
        && (await headers()).get("origin") !== config.origin) return { mode, code: "failed" };
    const sessionUser = (await auth())?.user?.id;
    const flags: Omit<GoogleIntent, "stateHash"> = { mode };

    if (isMemberFlow(mode)) {
        if (!sessionUser) return { mode, code: "failed" };
        const user = await currentGoogleAccount(sessionUser);
        if (!user || !eligibleGoogleUser(user, config) || (mode === "password" && isGoogleAdminAccount(user))) return { mode, code: "failed" };
        flags.userId = sessionUser;
        flags.version = user.sessionVersion;
        if (mode === "link") {
            const password = readPassword(data.get("currentPassword"));
            if (user.googleIdentity || !user.passwordHash || !password || !(await bcrypt.compare(password, user.passwordHash))) {
                return { mode, code: "password" };
            }
            flags.credential = googleDigest(user.passwordHash);
        } else {
            const password = readPassword(data.get("newPassword"));
            if (user.passwordHash || !user.googleIdentity || !password || password !== data.get("confirmPassword")) {
                return { mode, code: "new-password" };
            }
            flags.newPasswordHash = await bcrypt.hash(password, 12);
        }
    } else {
        if (sessionUser) return { mode, code: "signed-in" };
        const rawInvite = data.get("invite");
        if (rawInvite) {
            flags.invite = await readPilotAuthInvite(rawInvite);
            if (!flags.invite) return { mode, code: "invite" };
        }
    }

    const callback = new URL(GOOGLE_FINISH_PATH, config.origin);
    callback.searchParams.set("mode", mode);
    if (flags.invite) callback.searchParams.set("invite", flags.invite);
    try {
        const destination = await signIn("google", { redirect: false, redirectTo: callback.toString() },
            { prompt: "select_account" });
        const url = new URL(destination);
        const state = url.searchParams.get("state");
        if (url.origin + url.pathname !== GOOGLE_AUTH_URL || url.searchParams.get("client_id") !== config.clientId ||
            url.searchParams.get("redirect_uri") !== `${config.origin}${GOOGLE_CALLBACK_PATH}` || !state ||
            !(await writeGoogleIntent(flags, state))) return { mode, code: "failed" };
        return { url: url.href, mode };
    } catch { return { mode, code: "failed" }; }
}

export async function startGoogleAuth(data: FormData): Promise<void> {
    const result = await authorizationUrl(data);
    if (stageGoogle()) console.info("[google-stage] start", result.url ? "provider-redirect" : result.code ?? "failed");
    redirect(result.url ?? googleErrorPath(result.mode, result.code));
}
