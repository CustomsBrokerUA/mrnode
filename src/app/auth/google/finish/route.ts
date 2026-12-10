import { auth } from "@/auth";
import { NextRequest, NextResponse } from "next/server";
import { googleAuthConfig, googleModeSchema } from "@/lib/google-auth-policy";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";

const stageGoogle = () => process.env.RENDER_EXTERNAL_URL === "https://mrnode-google-pilot.onrender.com" && process.env.MRNODE_GOOGLE_RECOVERY_E2E === "1";

export async function GET(request: NextRequest) {
    const { searchParams, origin } = request.nextUrl;
    const base = googleAuthConfig()?.origin ?? origin;
    const session = await auth();
    const user = session?.user;
    const go = (path: string) => NextResponse.redirect(new URL(path, base), 303);
    if (stageGoogle()) console.info("[google-stage] finish", user?.id ? "session" : "no-session");
    if (!user?.id) return go("/login?google=failed");
    const mode = googleModeSchema.safeParse(searchParams.get("mode"));
    if (mode.success && mode.data === "link") return go("/dashboard/settings?google=linked#google-account");
    if (mode.success && mode.data === "password") return go("/dashboard/settings?google=password-set#google-account");
    const invite = await readPilotAuthInvite(searchParams.get("invite"));
    if (invite) return go(`/invite/${invite}`);
    const hasCompany = user.companyId || user.activeCompanyId || user.companies?.length;
    return go(hasCompany ? "/dashboard" : "/onboarding");
}
