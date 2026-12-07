import RegisterForm from "./register-form";
import { readInviteToken } from "@/lib/invitation-token";
export const metadata = { referrer: "no-referrer" as const };

export default async function RegisterPage({ searchParams }: {
    searchParams: Promise<{ invite?: string | string[] }>;
}) {
    const { invite } = await searchParams;
    return <RegisterForm invite={readInviteToken(invite)} />;
}
