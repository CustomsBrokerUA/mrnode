import { isTokenBasedBackgroundSync } from "@/lib/background-sync-mode";
import { isMobileCabinetRolloutEnabled } from "@/lib/mobile-cabinet-rollout";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { GoogleAccountSection } from "@/components/settings/google-account-section";
import { googleSettings } from "@/lib/google-auth";
import { googleMessage } from "@/lib/google-auth-policy";
import { getUserProfile } from "@/actions/user";
import { getCompanyInfo } from "@/actions/company";
import { getExcelPreference } from "@/actions/excel-preferences";
import SettingsPageClient from "./page-client";
import { resolveSettingsCompany } from "./settings-company-scope";

export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ google?: string | string[]; section?: string | string[]; panel?: string | string[]; company?: string | string[] }> }) {
    const [session, params] = await Promise.all([auth(), searchParams]);
    const area = params.section === "appearance" || params.section === "company" ? params.section : "account";
    const userId = session?.user?.id;
    const [userProfile, memberships, google, excelPreference] = await Promise.all([
        getUserProfile(),
        area === "company" && userId ? db.userCompany.findMany({
            where: { userId, isActive: true, company: { isActive: true, deletedAt: null } },
            select: { company: { select: { id: true, name: true, edrpou: true } } },
            orderBy: { company: { name: 'asc' } },
        }).catch(() => []) : [],
        userId ? googleSettings(userId) : null,
        area === "appearance" ? getExcelPreference() : null,
    ]);
    const companyOptions = memberships.map(row => row.company);
    const requestedCompany = area === "company" && params.company !== undefined;
    const allowed = resolveSettingsCompany(companyOptions, params.company);
    const companyInfo = allowed ? await getCompanyInfo(allowed.id) : null;

    if (!userProfile) {
        return (
            <div className="max-w-4xl mx-auto">
                <div className="text-center py-12">
                    <p className="text-slate-500">Помилка завантаження профілю</p>
                </div>
            </div>
        );
    }

    return <SettingsPageClient key={companyInfo?.id ?? area} userProfile={userProfile} companyInfo={companyInfo}
        area={area} companyOptions={companyOptions} explicitCompanyScope={area === "company"} requestedCompany={requestedCompany}
        excelPreference={excelPreference}
        showExportSettings={params.panel === "export"}
        hasLocalPassword={google?.hasPassword ?? true}
        automaticSyncOnly={isTokenBasedBackgroundSync()}
        mobileCabinetRollout={isMobileCabinetRolloutEnabled(true)}
        googleSection={google ? <GoogleAccountSection {...google} message={params.google === "linked" && !google.linked || params.google === "password-set" && !google.hasPassword ? null : googleMessage(params.google)} /> : null} />;
}
