import { auth } from "@/auth";
import { redirect } from "next/navigation";
import { isInvitationPilotRecipient } from "@/lib/invitation-pilot";
import OnboardingClient from "./onboarding-client";

export default async function OnboardingPage() {
    const account = (await auth())?.user;
    if (!account?.id) redirect("/login");
    return <OnboardingClient pilot={isInvitationPilotRecipient(account.email)} />;
}
