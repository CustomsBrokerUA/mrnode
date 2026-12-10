import { Suspense } from "react";
import { getDashboardAnalytics } from "@/actions/analytics";
import { auth } from "@/auth";
import DashboardPageClient from "./page-client";
import DashboardLoading from "./loading";
import { db } from "@/lib/db";
import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";
import { getPilotOverview } from "@/actions/pilot-overview";
import PilotOverview from "./overview/pilot-overview";
import { AccountSecurityNotice } from "@/components/settings/account-security-notice";

export const dynamic = 'force-dynamic';

async function DashboardContent({ classic }: { classic: boolean }) {
    const session = await auth();

    // Більш надійний спосіб отримання activeCompanyId
    let activeCompanyId = session?.user?.activeCompanyId || '';

    if (!activeCompanyId && session?.user?.id) {
        const dbUser = await db.user.findUnique({
            where: { id: session.user.id },
            select: { activeCompanyId: true }
        });
        activeCompanyId = dbUser?.activeCompanyId || '';
    }

    // Якщо все ще порожньо, спробуємо отримати ID активної компанії через lib (fallback на першу доступну)
    if (!activeCompanyId) {
        const { getActiveCompanyWithAccess } = await import("@/lib/company-access");
        const access = await getActiveCompanyWithAccess();
        if (access.success && access.companyId) {
            activeCompanyId = access.companyId;
        }
    }

    const pilot = await getArchiveFormPilotContext();
    if (!classic && pilot?.companyId === activeCompanyId) {
        const overview = await getPilotOverview().catch(() => null);
        if (overview) return <PilotOverview snapshot={overview} />;
    }
    const analytics = await getDashboardAnalytics();
    return <DashboardPageClient analytics={analytics} activeCompanyId={activeCompanyId} companyFilterPilot={pilot?.companyId === activeCompanyId} />;
}

export default async function DashboardPage({ searchParams }: { searchParams?: Promise<{ view?: string | string[] }> }) {
    const classic = (await searchParams)?.view === "classic";
    return (
        <>
            <Suspense fallback={null}><AccountSecurityNotice /></Suspense>
            <Suspense fallback={<DashboardLoading />}>
                <DashboardContent classic={classic} />
            </Suspense>
        </>
    );
}
