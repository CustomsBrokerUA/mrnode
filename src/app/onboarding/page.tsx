import { auth } from "@/auth";
import { redirect } from "next/navigation";
import OnboardingClient from "./onboarding-client";

export default async function OnboardingPage() {
    if (!(await auth())?.user?.id) redirect("/login");
    return <OnboardingClient />;
}
