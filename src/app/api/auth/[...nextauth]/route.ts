import { handlers } from "@/auth";
import { NextRequest, NextResponse } from "next/server";
import { clearGoogleIntent, readGoogleIntent } from "@/lib/google-auth-intent";
import { GOOGLE_ADMIN_CUSTOM_HOST, GOOGLE_ADMIN_CUSTOM_ORIGIN, GOOGLE_CALLBACK_PATH, GOOGLE_FINISH_PATH, googleAuthConfig, googleErrorPath } from "@/lib/google-auth-policy";
import { googleIntentContext } from "@/lib/google-auth";

const stageGoogle = () => process.env.RENDER_EXTERNAL_URL === "https://mrnode-google-pilot.onrender.com" && process.env.MRNODE_GOOGLE_RECOVERY_E2E === "1";

export async function GET(request: NextRequest) {
    if (request.nextUrl.pathname !== GOOGLE_CALLBACK_PATH) return handlers.GET(request);
    const config = googleAuthConfig();
    // Do not accept a callback to the legacy host for the custom-domain pilot.
    if ((config?.publicLogin || config?.adminPilotUserId) && config.origin === GOOGLE_ADMIN_CUSTOM_ORIGIN
        && request.headers.get("host") !== GOOGLE_ADMIN_CUSTOM_HOST) {
        return NextResponse.redirect(new URL(googleErrorPath(), config.origin), 303);
    }
    const state = request.nextUrl.searchParams.get("state");
    const intent = await readGoogleIntent(state);
    if (stageGoogle()) console.info("[google-stage] callback", !config ? "no-config" : !intent ? "no-intent" : request.nextUrl.searchParams.has("error") ? "provider-error" : "intent-ok");
    if (!intent || !config) return NextResponse.redirect(new URL(googleErrorPath(), config?.origin ?? request.nextUrl.origin), 303);
    await clearGoogleIntent();
    if (request.nextUrl.searchParams.has("error")) {
        return NextResponse.redirect(new URL(googleErrorPath(intent.mode, "cancelled", intent.invite), config.origin), 303);
    }
    // Auth.js's general callback cookie may be changed by another tab. Supply
    // the continuation from the validated Google state, never from browser input.
    const callback = new URL(GOOGLE_FINISH_PATH, config.origin);
    callback.searchParams.set("mode", intent.mode);
    if (intent.invite) callback.searchParams.set("invite", intent.invite);
    const incoming = new URL(request.url);
    incoming.searchParams.set("callbackUrl", callback.toString());
    const boundRequest = new NextRequest(incoming, { headers: request.headers });
    const response = await googleIntentContext.run(intent, () => handlers.GET(boundRequest));
    if (stageGoogle()) {
        const dest = response.headers.get("location");
        let kind = "no-location";
        if (dest) try {
            const u = new URL(dest, config.origin);
            const err = u.searchParams.get("error");
            kind = u.pathname === GOOGLE_FINISH_PATH ? "finish" : err === "AccessDenied" ? "auth-access-denied" : err === "Configuration" ? "auth-configuration" : u.searchParams.get("google") === "failed" ? "app-denied" : "other-redirect";
        } catch { kind = "invalid-location"; }
        console.info("[google-stage] callback-result", response.status, kind);
    }
    return response;
}

export const POST = handlers.POST;
