export const MAIL_MONITOR_URL = "/dashboard/admin/mail-check";
const MAX_AGE_MS = 2 * 60 * 60_000 + 10 * 60_000;
// The first eligible trigger can be one tick later than in the previous slot.
// Confirmation takes another tick, or two if the next one starts just under 15 minutes later.
const AUTOMATIC_MAX_AGE_MS = MAX_AGE_MS + (15 + 2 * 15) * 60_000;

const incidentMessages: Record<string, string> = {
    "provider-rejected": "Не вдалося надіслати контрольний лист через Resend.",
    "not-delivered": "Resend прийняв лист, але він не з’явився в тестовій скриньці за 10 хвилин.",
    spam: "Контрольний лист потрапив до спаму.",
    "check-unavailable": "Не вдалося перевірити доставку. Це ще не означає, що Resend не працює.",
};

export type InviteMailBannerNotice = { level: "alert" | "warning"; text: string };

export function inviteMailBannerNotice(health: {
    incident: string | null;
    status: string;
    observedAt: Date;
    lastDeliveredAt: Date | null;
} | null, now = new Date()): InviteMailBannerNotice | null {
    if (health?.incident && Object.hasOwn(incidentMessages, health.incident)) {
        return { level: health.incident === "check-unavailable" ? "warning" : "alert", text: incidentMessages[health.incident] };
    }
    if (!health?.lastDeliveredAt) {
        return { level: "warning", text: "Доставку контрольного листа ще не підтверджено." };
    }
    if (now.getTime() - health.lastDeliveredAt.getTime() > MAX_AGE_MS) {
        return { level: "warning", text: "Понад дві години немає підтвердженої доставки. Перевірте сам моніторинг." };
    }
    return null;
}

type BannerHealth = NonNullable<Parameters<typeof inviteMailBannerNotice>[0]>;

export function combinedMailBannerNotice(manual: BannerHealth | null, automatic: BannerHealth | null,
    bridgeEnabled: boolean, now = new Date()): InviteMailBannerNotice | null {
    if (!bridgeEnabled) return inviteMailBannerNotice(manual, now);
    const stale = !automatic || now.getTime() - automatic.observedAt.getTime() > AUTOMATIC_MAX_AGE_MS;
    // Starting a manual check is not a new verdict.
    if (manual && manual.status !== 'waiting' && (!automatic || manual.observedAt > automatic.observedAt)) {
        const notice = inviteMailBannerNotice(manual, now);
        if (notice && manual.observedAt.getTime() + MAX_AGE_MS >= now.getTime()) return notice;
    }
    if (stale) return { level: 'warning', text: 'Давно немає результату автоматичної перевірки Gmail. Це не підтверджує збій доставки.' };
    if (automatic.status === 'not-delivered') {
        return { level: 'alert', text: 'Gmail не знайшов очікуваного контрольного листа. Причину доставки ще не встановлено.' };
    }
    if (automatic.status === 'delivered') return null;
    return inviteMailBannerNotice(automatic, now);
}
