'use client';

import { createContext, useContext } from 'react';
import Link from 'next/link';
import BackgroundSyncIndicator, { BACKGROUND_SYNC_UPDATED_EVENT } from './background-sync-indicator';

// undefined means legacy or demo; null means automatic mode with no default company.
export const ScopedBackgroundSync = createContext<string | null | undefined>(undefined);
export const OnlineOnlyBackgroundSync = createContext(false);
export const AccountSyncDriver = createContext(false);
const refreshScopedScreen = () => window.dispatchEvent(new Event(BACKGROUND_SYNC_UPDATED_EVENT));

// One surface has one presence owner; a combined selection never wakes every company.
export function CompanyBackgroundSync({ companyIds, companyName, syncPage = false }: {
    companyIds: readonly string[];
    companyName?: string;
    syncPage?: boolean;
}) {
    const defaultSyncCompany = useContext(ScopedBackgroundSync);
    const onlineOnly = useContext(OnlineOnlyBackgroundSync);
    const accountDriver = useContext(AccountSyncDriver);
    if (defaultSyncCompany === undefined || (accountDriver && syncPage)) return null;
    if (companyIds.length > 1 && !syncPage) {
        return <p className="text-sm text-slate-600 dark:text-slate-300">
            <Link className="underline underline-offset-2" href="/dashboard/sync">Стан синхронізації за компаніями</Link>
        </p>;
    }
    const id = companyIds.length === 1 ? companyIds[0] : syncPage ? defaultSyncCompany : null;
    return id ? <BackgroundSyncIndicator companyId={id} companyName={companyName}
        hideStatus={syncPage} onlineOnly={onlineOnly} observeOnly={accountDriver} onDataReady={refreshScopedScreen} /> : null;
}
