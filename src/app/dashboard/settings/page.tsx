import { auth } from "@/auth";
import { GoogleAccountSection } from "@/components/settings/google-account-section";
import { googleSettings } from "@/lib/google-auth";
import { googleMessage } from "@/lib/google-auth-policy";
import { getUserProfile } from "@/actions/user";
import { getCompanyInfo } from "@/actions/company";
import { getArchiveFormPilotContext } from "@/lib/archive-form-pilot-access";
import SettingsPageClient from "./page-client";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ google?: string | string[] }> }) {
    const [session, params] = await Promise.all([auth(), searchParams]);
    const [userProfile, companyInfo, pilot, google] = await Promise.all([
        getUserProfile(), getCompanyInfo(), getArchiveFormPilotContext(),
        session?.user?.id ? googleSettings(session.user.id) : null,
    ]);

    if (!userProfile) {
        return (
            <div className="max-w-4xl mx-auto">
                <div className="text-center py-12">
                    <p className="text-slate-500">Помилка завантаження профілю</p>
                </div>
            </div>
        );
    }

    return <SettingsPageClient userProfile={userProfile} companyInfo={companyInfo}
        settingsPilot={!!pilot && pilot.companyId === companyInfo?.id}
        hasLocalPassword={google?.hasPassword ?? true}
        googleSection={google ? <GoogleAccountSection {...google} message={params.google === "linked" && !google.linked || params.google === "password-set" && !google.hasPassword ? null : googleMessage(params.google)} /> : null} />;
}
