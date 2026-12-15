'use server';

import { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getInvitationPilot, invitationAuthMode } from '@/lib/invitation-pilot';
import type { InboxNotification, NotificationInbox, NotificationView } from '@/lib/notification-inbox';
import { currentNoticeMembership, NEW_DECLARATION_NOTICE } from '@/lib/new-declaration-notices';
import { acceptInvitation, rejectInvitation } from './companies';

const PAGE_SIZE = 20;
const fetchError = 'Не вдалося завантажити сповіщення. Спробуйте ще раз.';
const updateError = 'Не вдалося оновити сповіщення. Спробуйте ще раз.';

// Resolve source invitations before counting/paging. Old notification rows
// may only carry a token, but a present invitation ID is never overridden.
function scopedRows(userId: string, email: string, now: Date, id?: string) {
    const pilot = getInvitationPilot(process.env, now);
    const isPilot = pilot ? Prisma.sql`(i."companyId" = ${pilot.companyId} AND lower(i.email) = ${pilot.email})` : Prisma.sql`false`;
    const broadVerification = process.env.MRNODE_INVITE_EMAIL_VERIFICATION_ENABLED === '1';
    return Prisma.sql`
        SELECT n.id,
            CASE WHEN n.type = ${NEW_DECLARATION_NOTICE}
                THEN 'Нових оформлених МД: ' || (n.data->>'count') ELSE n.title END AS title,
            CASE WHEN n.type = ${NEW_DECLARATION_NOTICE} THEN nc.name ELSE n.message END AS message,
            CASE WHEN n.type = ${NEW_DECLARATION_NOTICE} THEN nc.id END AS "archiveCompanyId",
            n.read, n."createdAt", n."dismissedAt", i.id AS "invitationId",
            CASE
                WHEN n.type <> 'COMPANY_INVITE' THEN 'notice'
                WHEN i.id IS NULL THEN 'unavailable'
                WHEN i.status = 'ACCEPTED' THEN 'accepted'
                WHEN i.status = 'REJECTED' THEN 'rejected'
                WHEN i.status = 'CANCELLED' THEN 'cancelled'
                WHEN i.status = 'EXPIRED' THEN 'expired'
                WHEN i.status <> 'PENDING' THEN 'unavailable'
                WHEN i."expiresAt" <= ${now} THEN 'expired'
                WHEN c.id IS NULL OR c."deletedAt" IS NOT NULL OR NOT c."isActive"
                    OR i.role NOT IN ('MEMBER', 'VIEWER') THEN 'unavailable'
                WHEN i."requiresEmailConfirmation" THEN
                    CASE WHEN ${broadVerification} OR ${isPilot} THEN 'verification' ELSE 'reissue' END
                WHEN ${isPilot} THEN 'reissue'
                WHEN i."targetUserId" IS NULL THEN 'verification'
                ELSE 'pending'
            END AS status
        FROM "Notification" n
        LEFT JOIN "CompanyInvitation" by_id
            ON n.type = 'COMPANY_INVITE' AND by_id.id = n.data->>'invitationId'
        LEFT JOIN "CompanyInvitation" by_token
            ON n.type = 'COMPANY_INVITE' AND NULLIF(n.data->>'invitationId', '') IS NULL
            AND by_token.token = n.data->>'token'
        LEFT JOIN "CompanyInvitation" i
            ON i.id = COALESCE(by_id.id, by_token.id)
            AND lower(i.email) = ${email} AND (i."targetUserId" IS NULL OR i."targetUserId" = ${userId})
        LEFT JOIN "Company" c ON c.id = i."companyId"
        LEFT JOIN "Company" nc ON n.type = ${NEW_DECLARATION_NOTICE} AND nc.id = n.data->>'companyId'
        WHERE n."userId" = ${userId}
          AND (n.type <> ${NEW_DECLARATION_NOTICE} OR ${currentNoticeMembership(Prisma.sql`n."userId"`, Prisma.sql`nc.id`)})
          ${id ? Prisma.sql`AND n.id = ${id}` : Prisma.empty}
    `;
}

type Row = Omit<InboxNotification, 'createdAt' | 'dismissedAt' | 'archiveHref'> & { createdAt: Date; dismissedAt: Date | null; archiveCompanyId: string | null };
type PageRow = (Row | { id: null }) & { unreadCount: bigint };

export async function getUserNotifications(view: NotificationView = 'inbox', page = 1): Promise<NotificationInbox | { error: string }> {
    try {
        const account = (await auth())?.user;
        if (!account?.id) return { error: fetchError };
        const history = view === 'history';
        const offset = Number.isSafeInteger(page) && page > 0 && page <= Math.floor(2147483647 / PAGE_SIZE)
            ? (page - 1) * PAGE_SIZE : 0;
        // One statement gives the badge and page the same DB snapshot.
        const rows = await db.$queryRaw<PageRow[]>(Prisma.sql`
            WITH scoped AS (${scopedRows(account.id, account.email?.toLowerCase() ?? '', new Date())}),
            classified AS (
                SELECT *, ("dismissedAt" IS NULL AND status IN ('pending', 'notice')) AS in_inbox FROM scoped
            ), totals AS (
                SELECT COUNT(*) FILTER (WHERE in_inbox AND NOT read) AS "unreadCount" FROM classified
            ), visible AS (
                SELECT id, title, message, read, "createdAt", "dismissedAt", status, "archiveCompanyId"
                FROM classified WHERE in_inbox = ${!history}
                ORDER BY "createdAt" DESC, id DESC LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}
            )
            SELECT visible.*, totals."unreadCount" FROM totals LEFT JOIN visible ON true
            ORDER BY visible."createdAt" DESC, visible.id DESC
        `);
        const visible = rows.filter((row): row is Row & { unreadCount: bigint } => row.id !== null);
        return {
            unreadCount: Number(rows[0]?.unreadCount ?? 0),
            hasMore: visible.length > PAGE_SIZE,
            notifications: visible.slice(0, PAGE_SIZE).map(({ id, title, message, read, createdAt, dismissedAt, status, archiveCompanyId }) =>
                ({ id, title, message, read, createdAt: createdAt.toISOString(), dismissedAt: dismissedAt?.toISOString() ?? null,
                    status, ...(archiveCompanyId ? { archiveHref: `/dashboard/archive?notice=${encodeURIComponent(id)}` } : {}) })),
        };
    } catch {
        return { error: fetchError };
    }
}

export async function getNoticeArchiveCompany(notice: unknown) {
    if (typeof notice !== 'string' || !/^md-[a-f0-9]{64}$/.test(notice)) return null;
    const account = (await auth())?.user;
    if (!account?.id) return null;
    const [row] = await db.$queryRaw<{ archiveCompanyId: string }[]>(Prisma.sql`
        SELECT "archiveCompanyId" FROM (${scopedRows(account.id, account.email?.toLowerCase() ?? '', new Date(), notice)}) n
        WHERE "archiveCompanyId" IS NOT NULL
    `);
    return row?.archiveCompanyId ?? null;
}

export async function markNotificationAsRead(id: string) {
    try {
        const account = (await auth())?.user;
        if (!account?.id) return { error: updateError };
        const result = await db.notification.updateMany({ where: { id, userId: account.id }, data: { read: true } });
        return result.count ? { success: true } : { error: updateError };
    } catch { return { error: updateError }; }
}

export async function dismissNotification(id: string) {
    try {
        const account = (await auth())?.user;
        if (!account?.id) return { error: updateError };
        const result = await db.notification.updateMany({
            where: { id, userId: account.id, dismissedAt: null }, data: { dismissedAt: new Date() },
        });
        return result.count ? { success: true } : { error: updateError };
    } catch { return { error: updateError }; }
}

export async function respondToNotificationInvitation(id: string, decision: 'accept' | 'reject') {
    try {
        const account = (await auth())?.user;
        if (!account?.id || !account.email || (decision !== 'accept' && decision !== 'reject')) return { error: updateError };
        const [row] = await db.$queryRaw<{ invitationId: string | null; status: string }[]>(Prisma.sql`
            SELECT "invitationId", status FROM (${scopedRows(account.id, account.email.toLowerCase(), new Date(), id)}) scoped
        `);
        const invitationId = row?.invitationId;
        if (!invitationId || row.status !== 'pending') return { error: 'Запрошення вже не активне. Перевірте історію.' };
        const invitation = await db.companyInvitation.findUnique({
            where: { id: invitationId, targetUserId: account.id, requiresEmailConfirmation: false },
            select: { token: true, targetUserId: true, companyId: true, email: true, requiresEmailConfirmation: true },
        });
        if (!invitation || invitationAuthMode(invitation) !== 'account') return { error: 'Запрошення вже не активне. Перевірте історію.' };
        // Canonical actions still validate the current account, expiry and
        // lifecycle; notification view state never grants membership.
        return decision === 'accept' ? await acceptInvitation(invitation.token) : await rejectInvitation(invitation.token);
    } catch { return { error: updateError }; }
}
