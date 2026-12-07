import LoginForm from "./login-form";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
export const metadata = { referrer: "no-referrer" as const };

export default async function LoginPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[] }>;
}) {
    const { invite } = await searchParams;
    return <LoginForm invite={await readPilotAuthInvite(invite)} />;
}
