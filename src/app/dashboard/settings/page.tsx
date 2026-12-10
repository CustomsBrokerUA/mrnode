import { isTokenBasedBackgroundSync } from "@/lib/background-sync-mode";
import { auth } from "@/auth";
import { GoogleAccountSection } from "@/components/settings/google-account-section";
import { googleSettings } from "@/lib/google-auth";
import { googleMessage } from "@/lib/google-auth-policy";
import { getUserProfile } from "@/actions/user";
import { getCompanyInfo } from "@/actions/company";
import { getExcelPreference } from "@/actions/excel-preferences";
import SettingsPageClient from "./page-client";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ google?: string | string[]; section?: string | string[]; panel?: string | string[] }> }) {
    const [session, params] = await Promise.all([auth(), searchParams]);
    const [userProfile, companyInfo, google, excelPreference] = await Promise.all([
        getUserProfile(), getCompanyInfo(),
        session?.user?.id ? googleSettings(session.user.id) : null,
        params.section === "appearance" ? getExcelPreference() : null,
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

    return <SettingsPageClient key={companyInfo?.id ?? "personal"} userProfile={userProfile} companyInfo={companyInfo}
        area={params.section === "appearance" || params.section === "company" ? params.section : "account"}
        excelPreference={excelPreference}
        showExportSettings={params.panel === "export"}
        hasLocalPassword={google?.hasPassword ?? true}
        automaticSyncOnly={isTokenBasedBackgroundSync()}
        googleSection={google ? <GoogleAccountSection {...google} message={params.google === "linked" && !google.linked || params.google === "password-set" && !google.hasPassword ? null : googleMessage(params.google)} /> : null} />;
}
