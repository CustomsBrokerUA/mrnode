'use server';

import { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { localAliasMutationGuardEnabled } from '@/lib/local-alias-mutation-guard';
import { getHistoricalAliasReadPilot,historicalAliasApprovedSql } from '@/lib/historical-alias-pilot-policy';
import { archiveVisibleSql } from '@/lib/archive-visibility';
import { db } from '@/lib/db';
import { revalidatePath } from 'next/cache';

const unavailable = { success: false, error: 'Коментарі недоступні.' } as const;
const writers = ['OWNER', 'MEMBER'];
const visibleComment = { id: true, text: true, createdAt: true, updatedAt: true } as const;
const validId = (id: string) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);

async function actor() {
    const user = (await auth())?.user;
    return user?.id && user.email ? { id: user.id, email: user.email } : null;
}

const writeScope = (user: {id:string; email:string}): Prisma.CompanyWhereInput => ({
    isActive: true, deletedAt: null,
    userCompanies: { some: { userId: user.id, isActive: true, role: { in: writers }, user: { email: user.email } } },
});

export async function getCommentsByDeclarationId(declarationId: string) {
    if (!validId(declarationId)) return unavailable;
    try {
        const user = await actor();
        if (!user) return unavailable;
        // Include both physical records without moving old comments. Scope,
        // role and same-company links are checked in the same query.
        const local=localAliasMutationGuardEnabled(), pilot=getHistoricalAliasReadPilot();
        const linkVisible=local||!pilot?Prisma.sql`true`:historicalAliasApprovedSql(pilot,true);
        const linkedIds = local||pilot ? Prisma.sql`
            OR (${linkVisible} AND c."declarationId" IN (
                SELECT linked."declarationId"
                FROM "DeclarationAliasLedger" source JOIN "DeclarationAliasLedger" linked
                  ON linked."companyId"=source."companyId"
                  AND coalesce(linked."canonicalId",linked."declarationId")=
                      coalesce(source."canonicalId",source."declarationId")
                JOIN "Declaration" lx ON lx.id=linked."declarationId" AND lx."companyId"=linked."companyId"
                LEFT JOIN "DeclarationSummary" ls ON ls."declarationId"=lx.id
                WHERE source."declarationId"=d.id AND source."companyId"=d."companyId"
                  AND ${archiveVisibleSql(Prisma.sql`lx."mrn"`,Prisma.sql`ls."declarationType"`)}
            ))` : Prisma.empty;
        // Use a single SQL statement for reading comments together with access
        // and role, rather than authorizing one query and reading another.
        const rows = await db.$queryRaw<Array<{
            canWrite: boolean; id: string | null; text: string | null; createdAt: Date | null; updatedAt: Date | null;
        }>>`
            SELECT uc.role IN ('OWNER','MEMBER') AS "canWrite", c.id, c.text, c."createdAt", c."updatedAt"
            FROM "Declaration" d
            JOIN "Company" co ON co.id=d."companyId"
            JOIN "UserCompany" uc ON uc."companyId"=co.id
            JOIN "User" u ON u.id=uc."userId"
            LEFT JOIN "DeclarationComment" c ON (c."declarationId"=d.id ${linkedIds})
            WHERE d.id=${declarationId} AND u.id=${user.id} AND u.email=${user.email}
                AND co."isActive" AND co."deletedAt" IS NULL AND uc."isActive" AND uc.role IN ('OWNER','MEMBER','VIEWER')
            ORDER BY c."createdAt" DESC, c.id ASC
        `;
        if (!rows.length) return unavailable;
        return { success: true as const, canWrite: rows[0].canWrite,
            data: rows.flatMap(({id,text,createdAt,updatedAt}) =>
                id && text !== null && createdAt && updatedAt ? [{id,text,createdAt,updatedAt}] : []) };
    } catch {
        return unavailable;
    }
}

export async function createComment(declarationId: string, text: string) {
    if (!validId(declarationId)) return unavailable;
    if (typeof text !== 'string' || !text.trim()) return { success: false as const, error: 'Коментар не може бути порожнім.' };
    try {
        const user = await actor();
        if (!user) return unavailable;
        const company = writeScope(user);
        const comment = await db.declarationComment.create({
            data: { declaration: { connect: { id: declarationId, company } }, text: text.trim() },
            select: visibleComment,
        });
        revalidatePath(`/dashboard/archive/${declarationId}`);
        return { success: true as const, data: comment };
    } catch {
        return unavailable;
    }
}

export async function updateComment(commentId: string, text: string) {
    if (!validId(commentId)) return unavailable;
    if (typeof text !== 'string' || !text.trim()) return { success: false as const, error: 'Коментар не може бути порожнім.' };
    try {
        const user = await actor();
        if (!user) return unavailable;
        const company = writeScope(user);
        const comment = await db.declarationComment.update({
            where: { id: commentId, declaration: { company } },
            data: { text: text.trim() },
            select: { ...visibleComment, declarationId: true },
        });
        const { declarationId, ...data } = comment;
        revalidatePath(`/dashboard/archive/${declarationId}`);
        return { success: true as const, data };
    } catch {
        return unavailable;
    }
}

export async function deleteComment(commentId: string) {
    if (!validId(commentId)) return unavailable;
    try {
        const user = await actor();
        if (!user) return unavailable;
        const company = writeScope(user);
        const { declarationId } = await db.declarationComment.delete({
            where: { id: commentId, declaration: { company } },
            select: { declarationId: true },
        });
        revalidatePath(`/dashboard/archive/${declarationId}`);
        return { success: true as const };
    } catch {
        return unavailable;
    }
}
