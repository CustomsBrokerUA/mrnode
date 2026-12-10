'use server';

import { auth } from '@/auth';
import { db } from '@/lib/db';
import { validateExcelPreset, type ExcelPreset } from '@/lib/excel-preset';

export type ExcelPreferenceState =
    | { ok: true; storage: 'account' | 'browser'; preset: ExcelPreset | null }
    | { ok: false; error: string };

const demoEmail = 'test@gmail.com';

export async function getExcelPreference(): Promise<ExcelPreferenceState> {
    const user = (await auth())?.user;
    if (!user?.id) return { ok: false, error: 'Увійдіть, щоб отримати налаштування Excel.' };
    if (user.email === demoEmail) return { ok: true, storage: 'browser', preset: null };
    try {
        const value = await db.userExcelPreference.findUnique({
            where: { userId: user.id },
            select: { columns: true, order: true },
        });
        const preset = validateExcelPreset(value);
        if (value && !preset) return { ok: false, error: 'Не вдалося прочитати шаблон Excel. Виберіть колонки й збережіть його ще раз.' };
        return { ok: true, storage: 'account', preset };
    } catch {
        return { ok: false, error: 'Не вдалося завантажити шаблон Excel. Спробуйте ще раз.' };
    }
}

export async function saveExcelPreference(input: unknown): Promise<ExcelPreferenceState> {
    const user = (await auth())?.user;
    if (!user?.id) return { ok: false, error: 'Увійдіть, щоб зберегти налаштування Excel.' };
    const preset = validateExcelPreset(input);
    if (!preset) return { ok: false, error: 'Виберіть хоча б одну доступну колонку.' };
    // Demo visitors share one identity; never give them a shared persistent preset.
    if (user.email === demoEmail) return { ok: true, storage: 'browser', preset };
    try {
        const { columns, order } = preset;
        await db.userExcelPreference.upsert({
            where: { userId: user.id },
            create: { userId: user.id, columns, order },
            update: { columns, order },
        });
        return { ok: true, storage: 'account', preset };
    } catch {
        return { ok: false, error: 'Не вдалося зберегти шаблон Excel. Спробуйте ще раз.' };
    }
}
