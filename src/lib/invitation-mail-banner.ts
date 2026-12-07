export const MAIL_MONITOR_URL = "/dashboard/admin/mail-check";
const MAX_AGE_MS = 2 * 60 * 60_000 + 10 * 60_000;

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
