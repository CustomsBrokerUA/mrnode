import RegisterForm from "./register-form";
import { readPilotAuthInvite } from "@/lib/invitation-pilot-auth";
export const metadata = { referrer: "no-referrer" as const };

export default async function RegisterPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[] }>;
}) {
    const { invite } = await searchParams;
    return <RegisterForm invite={await readPilotAuthInvite(invite)} />;
}
