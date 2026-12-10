import { headers } from "next/headers";
import RegisterForm from "./register-form";
import { readCompanyAuthInvite, readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
import { GoogleAuthButton } from "@/components/google-auth-button";
import { canRegisterWithGoogle, googleAuthConfig, googleMessage, showGoogleOnPageHost } from "@/lib/google-auth-policy";
export const metadata = { referrer: "no-referrer" as const };

export default async function RegisterPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[]; google?: string | string[] }>;
}) {
    const { invite, google } = await searchParams;
    const inviteToken = await readCompanyAuthInvite(invite);
    const foundConfig = googleAuthConfig();
    const requestHeaders = foundConfig?.publicLogin ? await headers() : null;
    const config = foundConfig && (!requestHeaders ||
        showGoogleOnPageHost(foundConfig, requestHeaders.get("host"), requestHeaders.get("x-forwarded-host")))
        ? foundConfig : null;
    const googleInvite = config && (!config.adminPilotUserId || config.publicLogin) && inviteToken
        ? await readPilotAuthInvite(inviteToken) : undefined;
    const googleEnabled = !!config && canRegisterWithGoogle(config) && (!invite || !!googleInvite);
    const googleButton = googleEnabled ? <GoogleAuthButton mode="register" invite={googleInvite} /> : undefined;
    const googleStatus = googleEnabled ? googleMessage(google) : null;
    return <RegisterForm inviteUnavailable={!!invite && !inviteToken} invite={inviteToken} googleButton={googleButton} googleStatus={googleStatus} />;
}
