'use server';

import { auth } from '@/auth';
import { db } from '@/lib/db';
import { DEFAULT_STATS_SETTINGS, readArchiveCardSettings, type ArchiveCardSettings } from '@/lib/archive-card-settings';

type PreferenceResult =
    | { ok: true; settings: ArchiveCardSettings; persistent: boolean }
    | { ok: false; error: string };

const accountError = 'Не вдалося перевірити акаунт. Оновіть сторінку.';
const demoEmail = 'test@gmail.com';

export async function getArchiveCardPreference(expectedUserId: string): Promise<PreferenceResult> {
    const user = (await auth())?.user;
    if (!user?.id || user.id !== expectedUserId) return { ok: false, error: accountError };
    if (user.email === demoEmail) return { ok: true, settings: DEFAULT_STATS_SETTINGS, persistent: false };

    try {
        const row = await db.userArchiveCardPreference.findUnique({
            where: { userId: user.id },
            select: { settings: true },
        });
        const settings = row ? readArchiveCardSettings(row.settings) : null;
        return { ok: true, settings: settings ?? DEFAULT_STATS_SETTINGS, persistent: true };
    } catch {
        return { ok: false, error: 'Не вдалося завантажити особисті налаштування карток.' };
    }
}

export async function saveArchiveCardPreference(expectedUserId: string, input: unknown): Promise<PreferenceResult> {
    const user = (await auth())?.user;
    if (!user?.id || user.id !== expectedUserId) return { ok: false, error: accountError };
    const settings = readArchiveCardSettings(input);
    if (!settings) return { ok: false, error: 'Некоректні налаштування карток. Оновіть сторінку й повторіть.' };
    // Public visitors use one shared demo identity; their display choices never enter the database.
    if (user.email === demoEmail) return { ok: true, settings, persistent: false };

    try {
        await db.userArchiveCardPreference.upsert({
            where: { userId: user.id },
            create: { userId: user.id, settings },
            update: { settings },
        });
        return { ok: true, settings, persistent: true };
    } catch {
        return { ok: false, error: 'Не вдалося зберегти налаштування. Спробуйте ще раз.' };
    }
}
