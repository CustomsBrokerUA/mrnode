import { getUserProfile } from "@/actions/user";
import { isTokenBasedBackgroundSync } from "@/lib/background-sync-mode";
import { isMobileCabinetRolloutEnabled } from "@/lib/mobile-cabinet-rollout";
import DashboardLayoutClient from "./layout-client";
import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";
import { SyncStatusProvider } from "@/contexts/sync-status-context";

import { AdminInviteMailBanner } from "@/components/admin-invite-mail-banner";
import { INVITE_MAIL_ADMIN_EMAIL, isInviteMailMonitorOperator } from "@/lib/invitation-mail-monitor-access";
import { getInviteMailBanner } from "./admin/mail-check/actions";

let lastExchangeRatesSyncDayKey: string | null = null;

export default async function DashboardLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const [userProfile, mobilePilot] = await Promise.all([
        getUserProfile(),
        getArchiveFormPilotContext(),
    ]);
    const mobilePilotCompanyId = mobilePilot?.companyId === userProfile?.activeCompanyId
        ? mobilePilot?.companyId
        : undefined;

    if (userProfile) {
        const now = new Date();
        const dayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        if (lastExchangeRatesSyncDayKey !== dayKey) {
            lastExchangeRatesSyncDayKey = dayKey;
            try {
                const { syncMissingExchangeRates } = await import('@/lib/exchange-rate-sync');
                void syncMissingExchangeRates().catch((e) => {
                    console.error('Background exchange rates sync failed:', e);
                });
            } catch (e) {
                console.error('Could not start background exchange rates sync:', e);
            }
        }
    }

    const mailAdmin = userProfile?.email?.toLowerCase() === INVITE_MAIL_ADMIN_EMAIL &&
        await isInviteMailMonitorOperator();

    return (
        <SyncStatusProvider>
            <DashboardLayoutClient userProfile={userProfile} mobilePilotCompanyId={mobilePilotCompanyId}
                mobileCabinetRollout={isMobileCabinetRolloutEnabled(!!userProfile)} automaticSyncOnly={isTokenBasedBackgroundSync()}>
                {mailAdmin && <AdminInviteMailBanner initial={await getInviteMailBanner()} />}
                {children}
            </DashboardLayoutClient>
        </SyncStatusProvider>
    );
}
