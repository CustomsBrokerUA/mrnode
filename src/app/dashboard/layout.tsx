import { getUserProfile } from "@/actions/user";
import { isOnlineOnlyBackgroundSync, isTokenBasedBackgroundSync } from "@/lib/background-sync-mode";
import { isMobileCabinetRolloutEnabled } from "@/lib/mobile-cabinet-rollout";
import DashboardLayoutClient from "./layout-client";
import { isArchiveFormRolloutEnabled } from "@/lib/archive-form-pilot";
import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";

import { ActiveMailActivity } from "@/components/active-mail-activity";
import { activeMailMonitorEnabled } from "@/lib/active-mail-monitor";
import { activeObserverConfig } from "@/lib/active-mail-observer-pull";
import { AdminInviteMailBanner } from "@/components/admin-invite-mail-banner";
import { WakeScreenRegistration } from "@/components/wake-screen-registration";
import { INVITE_MAIL_ADMIN_EMAIL, isInviteMailMonitorOperator } from "@/lib/invitation-mail-monitor-access";
import { getInviteMailBanner } from "./admin/mail-check/actions";

let lastExchangeRatesSyncDayKey: string | null = null;

export default async function DashboardLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const rolloutConfigured = isMobileCabinetRolloutEnabled(true);
    const [userProfile, mobilePilot] = await Promise.all([
        getUserProfile(),
        rolloutConfigured ? null : getArchiveFormPilotContext(),
    ]);
    const mobileCabinetRollout = !!userProfile && rolloutConfigured;
    const automaticSyncOnly = isTokenBasedBackgroundSync();
    // Keep the recovery control if any of the header-dependent compatibility modes is active.
    const showHeaderCompanyPicker = !(mobileCabinetRollout && isArchiveFormRolloutEnabled()
        && process.env.MRNODE_OVERVIEW_ROLLOUT_ENABLED === '1' && automaticSyncOnly);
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
        <DashboardLayoutClient userProfile={userProfile} mobilePilotCompanyId={mobilePilotCompanyId}
            mobileCabinetRollout={mobileCabinetRollout} automaticSyncOnly={automaticSyncOnly}
            onlineOnlySync={isOnlineOnlyBackgroundSync()}
            showHeaderCompanyPicker={showHeaderCompanyPicker}>
            {userProfile && <WakeScreenRegistration enabled={process.env.MRNODE_WAKE_SCREEN_ENABLED === "1"} />}
            {userProfile && userProfile.email.toLowerCase() !== "test@gmail.com" && activeMailMonitorEnabled() && activeObserverConfig() && <ActiveMailActivity />}
            {mailAdmin && <AdminInviteMailBanner initial={await getInviteMailBanner()} activeOnly={activeMailMonitorEnabled()} />}
            {children}
        </DashboardLayoutClient>
    );
}
