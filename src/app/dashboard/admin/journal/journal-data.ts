import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';

export const journalActions = {
    ADMIN_ATTACH_USER_TO_COMPANY: 'Додано доступ до компанії',
    ADMIN_SET_USER_COMPANY_ACCESS: 'Змінено доступ до компанії',
    ADMIN_SET_USER_ACTIVE_COMPANY: 'Змінено активну компанію',
    ADMIN_SOFT_DELETE_COMPANY: 'Компанію переміщено у видалені',
    ADMIN_PURGE_COMPANY: 'Компанію видалено назавжди',
    ADMIN_DELETE_USER: 'Акаунт видалено',
    ADMIN_PAUSE_BACKGROUND_SYNC: 'Призупинено автосинхронізацію',
    ADMIN_RESUME_BACKGROUND_SYNC: 'Відновлено автосинхронізацію',
    ADMIN_CANCEL_SYNC_JOB: 'Скасовано завдання синхронізації',
} as const;

type Action = keyof typeof journalActions;
type Cursor = { id: string; at: Date };
type Row = Cursor & {
    operation: Action;
    accessEnabled: boolean | null;
    actorName: string | null;
    companyName: string | null;
    accountName: string | null;
    status: string;
};

const pageSize = 30;

export function parseJournalCursor(value: unknown): Cursor | null {
    if (typeof value !== 'string' || !/^[\w-]{1,150}$/.test(value)) return null;
    const [timestamp, id, extra] = Buffer.from(value, 'base64url').toString('utf8').split('|');
    const at = new Date(timestamp);
    if (extra !== undefined || !id || !/^[\w-]{1,80}$/.test(id) ||
        !Number.isFinite(at.getTime()) || at.toISOString() !== timestamp ||
        timestamp.length !== 24) return null;
    return { id, at };
}

export async function readAdminJournal(cursor: Cursor | null) {
    // Prisma stores createdAt as UTC digits in timestamp without time zone.
    // Bind a UTC string, not a timestamptz cast in the database session timezone.
    const boundary = cursor
        ? Prisma.sql`AND (log."createdAt",log.id) < (${cursor.at.toISOString().slice(0, -1)}::timestamp,${cursor.id})`
        : Prisma.empty;
    const rows = await db.$queryRaw<Row[]>(Prisma.sql`
        WITH page AS (
            SELECT log.id, log.operation, log."createdAt" AS at, log.status, log."userId", log."companyId", log.meta
            FROM "OperationLog" log
            WHERE log.operation IN (${Prisma.join(Object.keys(journalActions))})
            ${boundary}
            ORDER BY log."createdAt" DESC, log.id DESC
            LIMIT ${pageSize + 1}
        )
        SELECT page.id, page.at, page.operation, page.status,
            left(actor."fullName",160) AS "actorName", left(company.name,160) AS "companyName",
            left(target."fullName",160) AS "accountName",
            CASE WHEN page.operation = 'ADMIN_SET_USER_COMPANY_ACCESS'
                AND jsonb_typeof(page.meta->'isActive') = 'boolean'
                THEN (page.meta->>'isActive')::boolean END AS "accessEnabled"
        FROM page
        LEFT JOIN "User" actor ON actor.id = page."userId"
        LEFT JOIN "Company" company ON company.id = CASE
            WHEN page.operation = 'ADMIN_PURGE_COMPANY' THEN NULL
            ELSE coalesce(page."companyId",page.meta->>'companyId') END
        LEFT JOIN "User" target ON target.id = CASE
            WHEN page.operation IN ('ADMIN_ATTACH_USER_TO_COMPANY','ADMIN_SET_USER_COMPANY_ACCESS','ADMIN_SET_USER_ACTIVE_COMPANY')
                THEN page.meta->>'targetUserId' END
        ORDER BY page.at DESC,page.id DESC
    `);
    const visible = rows.slice(0, pageSize);
    const oldest = visible.at(-1);
    return {
        rows: visible,
        older: rows.length > pageSize && oldest
            ? Buffer.from(`${oldest.at.toISOString()}|${oldest.id}`).toString('base64url')
            : null,
    };
}

export function journalAction(row: Pick<Row, 'operation' | 'accessEnabled' | 'status'>) {
    if (row.status !== 'success') return 'Спроба: ' + journalActions[row.operation].toLocaleLowerCase('uk-UA');
    if (row.operation === 'ADMIN_SET_USER_COMPANY_ACCESS' && row.accessEnabled !== null) {
        return row.accessEnabled ? 'Відновлено доступ до компанії' : 'Вимкнено доступ до компанії';
    }
    return journalActions[row.operation];
}

export function journalTarget(row: Pick<Row, 'operation' | 'accountName' | 'companyName'>) {
    if (row.operation === 'ADMIN_PURGE_COMPANY') return 'Компанія: назву не збережено';
    if (row.operation === 'ADMIN_DELETE_USER') return 'Акаунт: ім’я не збережено';
    const company = row.companyName?.trim() || 'Назву компанії не збережено';
    if (row.operation === 'ADMIN_ATTACH_USER_TO_COMPANY' || row.operation === 'ADMIN_SET_USER_COMPANY_ACCESS'
        || row.operation === 'ADMIN_SET_USER_ACTIVE_COMPANY') {
        return `${row.accountName?.trim() || 'Ім’я акаунта недоступне'} · ${company}`;
    }
    return company;
}
