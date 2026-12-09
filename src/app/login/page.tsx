import LoginForm from "./login-form";
import { readCompanyAuthInvite, readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
import { getPasswordRecoveryMailer } from '@/lib/invitation-email';
import { recoveryConfig } from "@/lib/password-recovery-policy";
import { GoogleAuthButton } from "@/components/google-auth-button";
import { googleAuthConfig, googleMessage } from "@/lib/google-auth-policy";
export const metadata = { referrer: "no-referrer" as const };

export default async function LoginPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[]; google?: string | string[]; googlePilot?: string | string[] }>;
}) {
    const { invite, google, googlePilot } = await searchParams;
    const inviteToken = await readCompanyAuthInvite(invite);
    const config = googleAuthConfig();
    const googleInvite = config && !config.adminPilotUserId && inviteToken ? await readPilotAuthInvite(inviteToken) : undefined;
    const googleEnabled = !!config && (config.adminPilotUserId
        ? !invite && (googlePilot === "1" || typeof google === "string")
        : !invite || !!googleInvite);
    const googleButton = googleEnabled ? <GoogleAuthButton mode="login" invite={googleInvite} /> : undefined;
    const googleStatus = googleEnabled ? googleMessage(google) : null;
    const recovery = recoveryConfig();
    const recoveryEnabled = !!recovery && !!getPasswordRecoveryMailer() &&
        (recovery.publicPasswords === true || process.env.MRNODE_PASSWORD_RESET_SHOW_LINK === 'true');
    return <LoginForm inviteUnavailable={!!invite && !inviteToken} invite={inviteToken} googleButton={googleButton} googleStatus={googleStatus} recoveryEnabled={recoveryEnabled} />;
}
