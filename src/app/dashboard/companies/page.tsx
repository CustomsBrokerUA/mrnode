import { auth } from "@/auth";
import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";
import { isMobileCabinetRolloutEnabled } from "@/lib/mobile-cabinet-rollout";
import { redirect } from "next/navigation";
import CompaniesPageClient from "./page-client";

export default async function CompaniesPage() {
  const session = await auth();

  if (!session || !session.user) {
    redirect("/login");
  }

  const pilot = await getArchiveFormPilotContext();
  return <CompaniesPageClient pilotCompanyId={pilot?.companyId} mobileCabinetRollout={isMobileCabinetRolloutEnabled(true)} />;
}
