import LoginForm from "./login-form";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
import { recoveryConfig } from "@/lib/password-recovery-policy";
export const metadata = { referrer: "no-referrer" as const };

export default async function LoginPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[] }>;
}) {
    const { invite } = await searchParams;
    return <LoginForm invite={await readPilotAuthInvite(invite)} recoveryEnabled={process.env.MRNODE_PASSWORD_RESET_SHOW_LINK === "true" && Boolean(recoveryConfig())} />;
}
