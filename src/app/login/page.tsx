import LoginForm from "./login-form";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
import { recoveryConfig } from "@/lib/password-recovery-policy";
import { GoogleAuthButton } from "@/components/google-auth-button";
import { googleAuthConfig, googleMessage } from "@/lib/google-auth-policy";
export const metadata = { referrer: "no-referrer" as const };

export default async function LoginPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[]; google?: string | string[]; googlePilot?: string | string[] }>;
}) {
    const { invite, google, googlePilot } = await searchParams;
    const inviteToken = await readPilotAuthInvite(invite);
    const config = googleAuthConfig();
    const googleEnabled = !!config && (config.adminPilotUserId
        ? !invite && (googlePilot === "1" || typeof google === "string")
        : !invite || !!inviteToken);
    const googleButton = googleEnabled ? <GoogleAuthButton mode="login" invite={inviteToken} /> : undefined;
    const googleStatus = googleEnabled ? googleMessage(google) : null;
    return <LoginForm invite={inviteToken} googleButton={googleButton} googleStatus={googleStatus} recoveryEnabled={process.env.MRNODE_PASSWORD_RESET_SHOW_LINK === "true" && Boolean(recoveryConfig())} />;
}
