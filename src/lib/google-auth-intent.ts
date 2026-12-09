import 'server-only';
import { createHash, timingSafeEqual } from "node:crypto";
import { encode, decode } from "next-auth/jwt";
import { cookies } from "next/headers";
import { z } from "zod";
import { GOOGLE_STATE_TTL, googleAuthConfig, googleModeSchema } from "./google-auth-policy";

const schema = z.object({
    mode: googleModeSchema,
    stateHash: z.string().regex(/^[a-f0-9]{64}$/),
    userId: z.string().uuid().optional(),
    version: z.number().int().nonnegative().optional(),
    credential: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    newPasswordHash: z.string().length(60).optional(),
    invite: z.string().max(200).optional(),
});
export type GoogleIntent = z.infer<typeof schema>;
const SALT = "mrnode-google-intent-v1";

function cookieName(secure: boolean) { return secure ? "__Host-mrnode-google-intent" : "mrnode-google-intent"; }
export function googleDigest(text: string) { return createHash("sha256").update(text).digest("hex"); }

export async function writeGoogleIntent(intent: Omit<GoogleIntent, "stateHash">, state: string) {
    const config = googleAuthConfig();
    if (!config) return false;
    const value = await encode({ token: { ...intent, stateHash: googleDigest(state) }, secret: config.secret, salt: SALT, maxAge: GOOGLE_STATE_TTL });
    (await cookies()).set(cookieName(config.secure), value, { path: "/", httpOnly: true, secure: config.secure, sameSite: "lax", maxAge: GOOGLE_STATE_TTL });
    return true;
}

export async function readGoogleIntent(state: string | null) {
    const config = googleAuthConfig();
    if (!config || !state || state.length > 4096) return null;
    const value = (await cookies()).get(cookieName(config.secure))?.value;
    if (!value) return null;
    try {
        const decoded = await decode({ token: value, secret: config.secret, salt: SALT });
        const parsed = schema.safeParse(decoded);
        if (!parsed.success || !decoded?.exp || decoded.exp <= Date.now() / 1000 ||
            !timingSafeEqual(Buffer.from(googleDigest(state), "hex"), Buffer.from(parsed.data.stateHash, "hex"))) return null;
        return parsed.data;
    } catch { return null; }
}

export async function clearGoogleIntent() {
    const config = googleAuthConfig();
    if (config) (await cookies()).set(cookieName(config.secure), "", { path: "/", maxAge: 0, httpOnly: true, secure: config.secure, sameSite: "lax" });
}
