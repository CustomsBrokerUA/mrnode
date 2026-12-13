import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';

export const backgroundHealthPageSize = 40;
export const backgroundHealthMaxPage = 250;
export const backgroundHealthQueryLimit = 80;

export function normalizeBackgroundHealthQuery(value: unknown): string {
    return typeof value === 'string'
        ? Array.from(value.trim()).slice(0, backgroundHealthQueryLimit).join('').trim()
        : '';
}

const scope = { isActive: true, deletedAt: null };
const failed: Prisma.BackgroundSyncStateWhereInput = { OR: [
    { blockedReason: { not: null } },
    { lastAttemptResult: { notIn: ['ok'] } },
] };
const evidence = {
    lastAttemptAt: true, lastAttemptKind: true, lastAttemptResult: true,
    lastAttemptOrigin: true, lastAttemptHttpStatus: true, lastCompletedAt: true,
    nextRunAt: true, nextListAt: true, blockedReason: true, pausedAt: true,
} satisfies Prisma.BackgroundSyncStateSelect;
const companySelect = { id: true, name: true, edrpou: true } satisfies Prisma.CompanySelect;

export async function readBackgroundHealth({ page, onlyFailures, query }: {
    page: number; onlyFailures: boolean; query: string;
}) {
    const pagination = {
        skip: (page - 1) * backgroundHealthPageSize,
        take: page === backgroundHealthMaxPage ? backgroundHealthPageSize : backgroundHealthPageSize + 1,
    };
    // Search active companies, not only those which already have a sync record.
    // Prisma binds the value; escape LIKE wildcards so the term stays literal.
    if (query) {
        const literal = query.replace(/[\\%_]/g, character => '\\' + character);
        const name: Prisma.CompanyWhereInput = { name: { contains: literal, mode: 'insensitive' } };
        const matches = await db.company.findMany({
            where: {
                ...scope,
                ...(/^[0-9]{1,10}$/.test(query)
                    ? { OR: [name, { edrpou: { startsWith: query } }] }
                    : name),
                ...(onlyFailures ? { backgroundSync: { is: failed } } : {}),
            },
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            ...pagination,
            select: { ...companySelect, backgroundSync: { select: evidence } },
        });
        return matches.map(({ backgroundSync: state, ...company }) => ({ company, state }));
    }

    const states = await db.backgroundSyncState.findMany({
        where: { company: scope, ...(onlyFailures ? failed : {}) },
        orderBy: [{ lastAttemptAt: { sort: 'desc', nulls: 'last' } }, { companyId: 'asc' }],
        ...pagination,
        select: { ...evidence, company: { select: companySelect } },
    });
    return states.map(({ company, ...state }) => ({ company, state }));
}
