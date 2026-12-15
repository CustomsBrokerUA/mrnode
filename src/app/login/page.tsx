import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import LoginForm from "./login-form";
import { readCompanyAuthInvite, readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
import { getPasswordRecoveryMailer } from '@/lib/invitation-email';
import { recoveryConfig } from "@/lib/password-recovery-policy";
import { GoogleAuthButton } from "@/components/google-auth-button";
import { canStartPublicGoogleLogin, googleAuthConfig, googleMessage, showGoogleOnPageHost } from "@/lib/google-auth-policy";
export const metadata = { referrer: "no-referrer" as const };

export default async function LoginPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[]; google?: string | string[]; googlePilot?: string | string[] }>;
}) {
    const { invite, google, googlePilot } = await searchParams;
    const [inviteToken, session] = await Promise.all([readCompanyAuthInvite(invite), auth()]);
    // A mobile browser can return to /login even though the Google session is
    // already established. Never render the sign-in form over a valid session.
    const user = session?.user;
    if (user?.id) {
        if (inviteToken) redirect(`/invite/${encodeURIComponent(inviteToken)}`);
        redirect(user.companyId || user.activeCompanyId || user.companies?.length ? "/dashboard" : "/onboarding");
    }
    const foundConfig = googleAuthConfig();
    const requestHeaders = foundConfig?.publicLogin ? await headers() : null;
    const config = foundConfig && (!requestHeaders ||
        showGoogleOnPageHost(foundConfig, requestHeaders.get("host"), requestHeaders.get("x-forwarded-host")))
        ? foundConfig : null;
    const googleInvite = config && (!config.adminPilotUserId || config.publicLogin) && inviteToken
        ? await readPilotAuthInvite(inviteToken) : undefined;
    const googleEnabled = !!config && (canStartPublicGoogleLogin(config)
        ? !invite || !!googleInvite
        : !invite && (googlePilot === "1" || typeof google === "string"));
    const googleButton = googleEnabled ? <GoogleAuthButton mode="login" invite={googleInvite} /> : undefined;
    const googleStatus = googleEnabled ? googleMessage(google) : null;
    const recovery = recoveryConfig();
    const recoveryEnabled = !!recovery && !!getPasswordRecoveryMailer() &&
        (recovery.publicPasswords === true || recovery.googleRegistration === true || process.env.MRNODE_PASSWORD_RESET_SHOW_LINK === 'true');
    return <LoginForm inviteUnavailable={!!invite && !inviteToken} invite={inviteToken} googleButton={googleButton} googleStatus={googleStatus} recoveryEnabled={recoveryEnabled} />;
}
