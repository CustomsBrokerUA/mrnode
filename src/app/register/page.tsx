import RegisterForm from "./register-form";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
import { GoogleAuthButton } from "@/components/google-auth-button";
import { canRegisterWithGoogle, googleAuthConfig, googleMessage } from "@/lib/google-auth-policy";
export const metadata = { referrer: "no-referrer" as const };

export default async function RegisterPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[]; google?: string | string[] }>;
}) {
    const { invite, google } = await searchParams;
    const inviteToken = await readPilotAuthInvite(invite);
    const config = googleAuthConfig();
    const googleEnabled = !!config && canRegisterWithGoogle(config) && (!invite || !!inviteToken);
    const googleButton = googleEnabled ? <GoogleAuthButton mode="register" invite={inviteToken} /> : undefined;
    const googleStatus = googleEnabled ? googleMessage(google) : null;
    return <RegisterForm invite={inviteToken} googleButton={googleButton} googleStatus={googleStatus} />;
}
