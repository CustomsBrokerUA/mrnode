import { isTokenBasedBackgroundSync } from "@/lib/background-sync-mode";
import React from 'react';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { pilotGoogleSettings } from './pilot-google';
import { GoogleAccountSection } from '@/components/settings/google-account-section';
import { pilotMembershipFilter } from './pilot-server';
import SettingsEditor from './editor';

export const dynamic = 'force-dynamic';
const legacy = '/dashboard/settings';

export default async function SettingsNavigationPilotPage({ searchParams }: {
    searchParams: Promise<{ section?: string | string[]; panel?: string | string[] }>;
}) {
    const where = await pilotMembershipFilter();
    if (!where) redirect(legacy);
    const membership = await db.userCompany.findFirst({
        where,
        select: {
            user: { select: { fullName: true, email: true, createdAt: true } },
            company: { select: { id: true, name: true, edrpou: true, customsToken: true, isActive: true, createdAt: true } },
        },
    }).catch(() => null);
    if (!membership) redirect(legacy);
    const { section, panel } = await searchParams;
    const area = section === 'appearance' || section === 'company' ? section : 'account';
    const { user, company } = membership;
    const google = area === 'account' ? await pilotGoogleSettings(where.userId) : null;
    return <SettingsEditor
        key={company.id}
        userProfile={user}
        companyInfo={{ id: company.id, name: company.name, edrpou: company.edrpou,
            hasToken: Boolean(company.customsToken), role: 'OWNER', isActive: company.isActive, createdAt: company.createdAt }}
        area={area}
        showExportSettings={panel === 'export'}
        hasLocalPassword={google?.hasPassword ?? true}
        automaticSyncOnly={isTokenBasedBackgroundSync()}
        googleSection={google ? <GoogleAccountSection {...google} message={null} /> : null}
    />;
}
