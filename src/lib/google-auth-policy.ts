import { z } from "zod";
import { readInviteToken } from "./invitation-token";

export const googleModes = ["login", "register", "link", "password"] as const;
export const googleModeSchema = z.enum(googleModes);
export type GoogleMode = z.infer<typeof googleModeSchema>;
export function isMemberFlow(mode: GoogleMode) { return mode === "link" || mode === "password"; }
export const GOOGLE_STATE_TTL = 300;
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_FINISH_PATH = "/auth/google/finish";
export const GOOGLE_CALLBACK_PATH = "/api/auth/callback/google";
const LEGACY_GOOGLE_ADMIN_ORIGIN = "https://mrnode.onrender.com";
export const GOOGLE_ADMIN_CUSTOM_ORIGIN = "https://mrnode.brokerua.com";
export const GOOGLE_ADMIN_CUSTOM_HOST = new URL(GOOGLE_ADMIN_CUSTOM_ORIGIN).host;
export const DEMO_EMAIL = "test@gmail.com";
export const GOOGLE_ADMIN_EMAIL = "andrii@brokerua.com";
export type GooglePilot = { pilotEmail: string; adminPilotUserId?: string };
export function eligibleGoogleUser(user: { id: string; email: string; role: string }, scope: GooglePilot) {
    const email = user.email.toLowerCase();
    if (email !== scope.pilotEmail || email === DEMO_EMAIL) return false;
    if (scope.adminPilotUserId) return email === GOOGLE_ADMIN_EMAIL && user.id === scope.adminPilotUserId;
    return user.role !== "ADMIN" && email !== GOOGLE_ADMIN_EMAIL;
}

const emailSchema = z.string().trim().toLowerCase().max(254).email();
const profileSchema = z.object({
    sub: z.string().min(1).max(255),
    email: emailSchema,
    email_verified: z.literal(true),
    hd: z.string().toLowerCase().optional(),
    name: z.string().trim().max(300).optional(),
});

export function readGoogleProfile(profile: unknown) {
    const parsed = profileSchema.safeParse(profile);
    if (!parsed.success) return null;
    const data = parsed.data;
    const domain = data.email.split("@").at(-1);
    return { ...data, authoritative: domain === "gmail.com" || !!data.hd && data.hd === domain };
}

export function googleAuthConfig(env: Record<string, string | undefined> = process.env, now = Date.now()) {
    const secret = env.AUTH_SECRET;
    const email = emailSchema.safeParse(env.MRNODE_GOOGLE_PILOT_EMAIL);
    const rawOrigin = env.MRNODE_GOOGLE_ORIGIN;
    if (!email.success || email.data === DEMO_EMAIL || !secret || secret.length < 32 || !rawOrigin) return null;
    let adminPilotUserId: string | undefined;
    let adminPilotUntil: number | undefined;
    const adminModeRequested = !!(env.MRNODE_GOOGLE_ADMIN_PILOT_USER_ID || env.MRNODE_GOOGLE_ADMIN_PILOT_UNTIL);
    if (email.data === GOOGLE_ADMIN_EMAIL || adminModeRequested) {
        const id = z.string().uuid().safeParse(env.MRNODE_GOOGLE_ADMIN_PILOT_USER_ID);
        const until = env.MRNODE_GOOGLE_ADMIN_PILOT_UNTIL ?? "";
        const expiry = Date.parse(until);
        if (email.data !== GOOGLE_ADMIN_EMAIL || !id.success ||
            !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(until) ||
            !Number.isFinite(expiry) || expiry <= now || expiry - now > 48 * 60 * 60 * 1000) return null;
        adminPilotUserId = id.data;
        adminPilotUntil = expiry;
    }
    try {
        const url = new URL(rawOrigin);
        const local = env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname) && url.protocol === "http:";
        if (url.origin !== rawOrigin || (url.protocol !== "https:" && !local)) return null;
        const customAdminPilot = !!adminPilotUserId && env.NODE_ENV === "production" && url.origin === GOOGLE_ADMIN_CUSTOM_ORIGIN;
        if (adminPilotUserId && env.NODE_ENV === "production") {
            if (url.origin !== LEGACY_GOOGLE_ADMIN_ORIGIN && url.origin !== GOOGLE_ADMIN_CUSTOM_ORIGIN) return null;
            if (customAdminPilot) {
                // The Auth.js server action prefers AUTH_URL, then NEXTAUTH_URL.
                // Do not start the custom-domain pilot via an inferred proxy URL or a base path.
                const authUrl = env.AUTH_URL ?? env.NEXTAUTH_URL;
                if (env.MRNODE_GOOGLE_BROKERUA_PILOT !== "1" ||
                    (authUrl !== url.origin && authUrl !== `${url.origin}/`)) return null;
            }
        }
        // The previous provider credentials remain untouched and are never a
        // fallback for the opted-in custom-domain administrator pilot.
        const clientId = (customAdminPilot ? env.MRNODE_GOOGLE_BROKERUA_ID_PENDING : env.AUTH_GOOGLE_ID)?.trim();
        const clientSecret = customAdminPilot ? env.MRNODE_GOOGLE_BROKERUA_SECRET_PENDING : env.AUTH_GOOGLE_SECRET;
        if (!clientId?.endsWith(".apps.googleusercontent.com") || !clientSecret?.trim()) return null;
        return { clientId, clientSecret, secret, pilotEmail: email.data, adminPilotUserId, adminPilotUntil, origin: url.origin, secure: !local };
    } catch { return null; }
}

export function googleErrorPath(mode?: GoogleMode, code = "failed", invite?: string) {
    const query = new URLSearchParams({ google: code });
    if (mode && isMemberFlow(mode)) return `/dashboard/settings?${query}#google-account`;
    const token = readInviteToken(invite);
    if (token) query.set("invite", token);
    return `/${mode === "register" ? "register" : "login"}?${query}`;
}

const googleMessages: Record<string, string> = {
    failed: "Не вдалося продовжити з Google. Спробуйте знову.",
    cancelled: "Дію через Google скасовано.",
    existing: "Акаунт MRNode уже є. Увійдіть паролем та підключіть Google у налаштуваннях.",
    unlinked: "Цей Google-акаунт не підключений. Якщо ви новий користувач, почніть із реєстрації.",
    conflict: "Цей Google-акаунт уже підключений або його не змогли підключити.",
    invite: "Використайте акаунт MRNode із поштою, на яку надійшло чинне запрошення.",
    "signed-in": "Ви вже увійшли. Для підключення Google відкрийте налаштування профілю.",
    password: "Не вдалося підтвердити поточний пароль MRNode.",
    "new-password": "Паролі мають збігатися й містити щонайменше 6 символів.",
    linked: "Google підключено. Тепер можна входити через Google.",
    "password-set": "Пароль MRNode створено. Тепер можна входити й за паролем.",
};
export function googleMessage(code: unknown) {
    return typeof code === "string" && Object.hasOwn(googleMessages, code) ? googleMessages[code] : null;
}
