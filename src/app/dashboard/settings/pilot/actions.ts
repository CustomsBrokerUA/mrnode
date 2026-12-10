'use server';

import { changeUserPassword, updateUserProfile } from '@/actions/user';
import { updateCustomsToken } from '@/actions/company';
import { getSyncSettings, updateSyncSettings } from '@/actions/company-settings';
import { verifiedEditableCompanyId } from './pilot-server';

const unavailable = 'Пілот завершився або активна компанія змінилася. Відкрийте налаштування знову.';

export async function savePilotProfile(formData: FormData) {
    if (!(await verifiedEditableCompanyId())) return { success: false, error: unavailable } as const;
    return updateUserProfile(formData);
}

export async function savePilotPassword(formData: FormData) {
    if (!(await verifiedEditableCompanyId())) return { success: false, error: unavailable } as const;
    return changeUserPassword(formData);
}

export async function savePilotCustomsToken(formData: FormData) {
    const companyId = await verifiedEditableCompanyId();
    if (!companyId) return { success: false, error: unavailable } as const;
    return updateCustomsToken(formData, companyId, true);
}

export async function readPilotSync() {
    const companyId = await verifiedEditableCompanyId();
    if (!companyId) return { success: false, error: unavailable, settings: undefined } as const;
    return getSyncSettings(companyId);
}

export async function savePilotSync(formData: FormData) {
    const companyId = await verifiedEditableCompanyId();
    if (!companyId) return { success: false, error: unavailable } as const;
    return updateSyncSettings(formData, companyId);
}
