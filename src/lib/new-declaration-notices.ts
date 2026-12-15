import 'server-only';

import { Prisma } from '@prisma/client';
import { getBackgroundSyncToday, shiftBackgroundSyncDay } from './background-sync-policy';

export const NEW_DECLARATION_NOTICE = 'NEW_CLEARED_DECLARATIONS';
const roles = ['OWNER', 'MEMBER', 'VIEWER'];

export function getRecentNoticeDays(kind: 'recent' | 'history' | 'recheck', today: string,
    lastRecentAt: Date | null, checkpoints: readonly { day: string; verifiedAt: Date | null }[]) {
    const yesterday = shiftBackgroundSyncDay(today, -1);
    if (kind !== 'recent' || !lastRecentAt || getBackgroundSyncToday(lastRecentAt) < yesterday) return [];
    return checkpoints.some(row => row.day === yesterday && row.verifiedAt)
        ? [today, yesterday] : [today];
}

export function isNoticeEligibleDeclaration(status: string | undefined, mrn: string | undefined, type: string | undefined) {
    // A positive clearance status and a known visible type are required.
    const normalizedType = type?.trim().toUpperCase().split(/[\s/]+/).filter(Boolean);
    const suffix = normalizedType?.at(-1);
    return status === 'CLEARED' && !!mrn && !/^\d{2}TS/i.test(mrn) &&
        !!suffix && !['TS', 'ЕЕ', 'EE', 'ПД', 'PD'].includes(suffix);
}

export function currentNoticeMembership(userId: Prisma.Sql, companyId: Prisma.Sql) {
    return Prisma.sql`EXISTS (
        SELECT 1 FROM "UserCompany" nm JOIN "Company" nc ON nc.id = nm."companyId"
        WHERE nm."userId" = ${userId} AND nm."companyId" = ${companyId}
            AND nm."isActive" AND nm.role = ANY(${roles}::text[]) AND nc."isActive" AND nc."deletedAt" IS NULL
    )`;
}

export async function appendNewDeclarationNotice(tx: Prisma.TransactionClient, companyId: string, at: Date) {
    const day = getBackgroundSyncToday(at);
    // Runs in the same transaction as the first accepted archive insert. The
    // existing company lock plus primary-key upsert prevents duplicate increments.
    // A dismissed digest stays dismissed even if more records arrive that day.
    await tx.$executeRaw(Prisma.sql`
        INSERT INTO "Notification" (id, "userId", type, title, message, read, data, "createdAt")
        SELECT 'md-' || encode(sha256(convert_to(jsonb_build_array(m."userId", c.id, ${day}::text)::text, 'UTF8')), 'hex'),
            m."userId", ${NEW_DECLARATION_NOTICE}, 'Нові оформлені МД', '', false,
            jsonb_build_object('companyId', c.id, 'day', ${day}::text, 'count', 1), ${at}
        FROM "UserCompany" m JOIN "Company" c ON c.id = m."companyId"
        WHERE c.id = ${companyId} AND c."isActive" AND c."deletedAt" IS NULL
            AND m."isActive" AND m.role = ANY(${roles}::text[])
        ON CONFLICT (id) DO UPDATE SET
            data = jsonb_set("Notification".data, '{count}', to_jsonb(("Notification".data->>'count')::integer + 1)),
            read = CASE WHEN "Notification"."dismissedAt" IS NULL THEN false ELSE "Notification".read END
        WHERE "Notification".type = ${NEW_DECLARATION_NOTICE}
          AND "Notification"."userId" = EXCLUDED."userId"
          AND "Notification".data->>'companyId' = EXCLUDED.data->>'companyId'
    `);
}
