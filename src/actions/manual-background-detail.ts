'use server';

import { Prisma } from '@prisma/client';
import { auth } from '@/auth';
import { db } from '@/lib/db';
import { getBackgroundSyncCompanyWhere } from '@/lib/background-sync-config';
import { getBackgroundSyncHistoryFloor, getBackgroundSyncToday } from '@/lib/background-sync-policy';
import { findDeletedDeclaration, lockDeclarationChanges } from '@/lib/deleted-declarations';
import { definitelyMissingDetail, hasManualDetailCredentialProof, manualCredentialSelect, manualDetailEnabled,
    MANUAL_DETAIL_ROLES, MANUAL_DETAIL_WINDOW_MS } from '@/lib/manual-background-detail';

const pageLimit = 30;
const validId = (id: string) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
const validGuid = (id: string | null): id is string => !!id && /^[\w.:/\-]{1,128}$/.test(id);
const ambiguousGuid = { ok: false, message: 'Цю МД не можна додати: в архіві компанії є кілька записів з тим самим ідентифікатором.' } as const;
const notAvailable = { ok: false, message: 'Ця дія недоступна для вибраної компанії.' } as const;

async function scope() {
    const rollout = getBackgroundSyncCompanyWhere();
    if (!manualDetailEnabled() || !rollout) return null;
    const user = (await auth())?.user;
    if (!user?.id || !user.email || user.email === 'test@gmail.com') return null;
    return { userId: user.id, rollout };
}
async function allowedCompany(
    tx: Prisma.TransactionClient, userId: string, rollout: Prisma.CompanyWhereInput,
    companyId?: string, explicit = false,
) {
    return tx.company.findFirst({ where: { AND:[ rollout, {
        id: companyId, isActive: true, deletedAt: null,
        ...(!explicit && { activeUsers: { some: { id: userId } } }),
        userCompanies: { some: { userId, isActive: true, role: { in: MANUAL_DETAIL_ROLES } } },
    }] }, select: { id: true, name: true, syncSettings: true, ...manualCredentialSelect } });
}
function ranges(now: Date) {
    const floor = getBackgroundSyncHistoryFloor(now);
    const today = getBackgroundSyncToday(now);
    return { floor, today };
}
const showEe = (x: unknown) => !!x && typeof x === 'object' && (x as {showEeDeclarations?:unknown}).showEeDeclarations === true;

export async function listMissingAutomaticDetails(mrn = "", selectedCompanyId?: string) {
    if (typeof mrn !== "string" || mrn.length > 128 ||
        (selectedCompanyId !== undefined && !validId(selectedCompanyId))) return null;
    const needle = mrn.trim().toUpperCase();
    const access = await scope();
    if (!access) return null;
    try {
        const now = new Date();
        return await db.$transaction(async tx => {
            const explicit = selectedCompanyId !== undefined;
            const company = await allowedCompany(tx, access.userId, access.rollout, selectedCompanyId, explicit);
            if (!company) return null;
            if (!hasManualDetailCredentialProof(company,now)) return { companyId: company.id, companyName: company.name, items: [], needsToken: true };
            const {floor,today} = ranges(now);
            const candidates = await tx.$queryRaw<Array<{id:string;mrn:string|null;xmlData:string|null}>>(Prisma.sql`
                WITH ambiguous_guid AS MATERIALIZED (
                    SELECT lower("customsId") AS guid FROM "Declaration"
                    WHERE "companyId"=${company.id} AND "customsId" IS NOT NULL
                    GROUP BY lower("customsId") HAVING count(*)>1
                )
                SELECT d.id,d.mrn,d."xmlData"
                FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId"=d.id
                WHERE d."companyId"=${company.id} AND d.status='CLEARED' AND nullif(trim(d.mrn),'') IS NOT NULL AND d."customsId" ~ ${'^[A-Za-z0-9_.:/-]{1,128}$'}
                    AND NOT EXISTS (SELECT 1 FROM ambiguous_guid a WHERE a.guid=lower(d."customsId"))
                    AND d.date >= ${floor}::date AND d.date < ${today}::date + INTERVAL '1 day'
                    ${needle ? Prisma.sql`AND upper(trim(d.mrn))=${needle}` : Prisma.empty}
                    AND (${showEe(company.syncSettings)} OR right(trim(coalesce(s."declarationType",'')),2)<>'ЕЕ')
                    AND CASE WHEN d."xmlData" IS NULL THEN true WHEN octet_length(d."xmlData")>65536 THEN false
                        ELSE (d."xmlData" ~ '^[[:space:]]*$' OR (
                          d."xmlData" ~ ${'^[[:space:]]*[{][[:space:]]*"data60_1"[[:space:]]*:'}
                          AND (d."xmlData" !~ ${'"data61_1"[[:space:]]*:'} OR d."xmlData" ~ ${'"data61_1"[[:space:]]*:[[:space:]]*(null|"")'})
                        )) END
                    AND NOT EXISTS (SELECT 1 FROM "DeletedDeclaration" x WHERE x."companyId"=d."companyId"
                        AND (x."customsId"=lower(trim(d."customsId")) OR x.mrn=upper(trim(d.mrn))))
                    AND EXISTS (SELECT 1 FROM "UserCompany" uc JOIN "User" u ON u.id=uc."userId"
                        JOIN "Company" c ON c.id=uc."companyId" WHERE u.id=${access.userId}
                        ${explicit ? Prisma.empty : Prisma.sql`AND u."activeCompanyId"=c.id`}
                        AND c.id=d."companyId" AND c."isActive" AND c."deletedAt" IS NULL
                        AND uc."isActive" AND uc.role IN ('OWNER','MEMBER'))
                ORDER BY d.date DESC,d.id ASC LIMIT ${pageLimit}
            `);
            return { companyId: company.id, companyName: company.name, needsToken: false, items: candidates.filter(c=>definitelyMissingDetail(c.xmlData))
                .map(({id,mrn})=>({id,mrn})) };
        });
    } catch { return null; }
}

export async function queueSingleAutomaticDetail(companyId: string, declarationId: string, mode?: 'selected') {
    if (!validId(companyId) || !validId(declarationId) || (mode !== undefined && mode !== 'selected')) return notAvailable;
    const access = await scope();
    if (!access) return notAvailable;
    try {
        return await db.$transaction(async tx => {
            await lockDeclarationChanges(tx,companyId);
            const now = new Date();
            const rollout = getBackgroundSyncCompanyWhere(now);
            if (!manualDetailEnabled() || !rollout) return notAvailable;
            const company = await allowedCompany(tx, access.userId, rollout, companyId, mode === 'selected');
            if (!company) return notAvailable;
            if (!hasManualDetailCredentialProof(company,now)) return {ok:false,message:'Спочатку перевірте доступ компанії до митниці.'} as const;
            const {floor,today} = ranges(now);
            const row = await tx.declaration.findFirst({ where:{id:declarationId,companyId,status:'CLEARED'},
                select:{customsId:true,mrn:true,date:true,xmlData:true,summary:{select:{declarationType:true}}} });
            const priorityDay = row?.date.toISOString().slice(0,10) ?? '';
            if (!row || priorityDay < floor || priorityDay > today || !row.mrn?.trim() || !validGuid(row.customsId) || !definitelyMissingDetail(row.xmlData) ||
                (!showEe(company.syncSettings) && row.summary?.declarationType?.trim().endsWith('ЕЕ')) ||
                await findDeletedDeclaration(tx,companyId,row)) return {ok:false,message:'Не знайдено декларацію без деталей у доступному періоді.'} as const;
            const guid = row.customsId;
            const [{ matches }] = await tx.$queryRaw<[{matches:number}]>`
                SELECT count(*)::int AS matches FROM "Declaration"
                WHERE "companyId"=${companyId} AND lower("customsId")=lower(${guid})
            `;
            if (matches !== 1) return ambiguousGuid;
            if (await tx.backgroundSyncDetail.count({where:{companyId,guid}})) return {ok:true,status:'already-queued'} as const;
            const occupied = await tx.backgroundSyncDetail.count({where:{companyId,requestedBy:{not:null}}});
            const recent = company.backgroundSync?.lastManualDetailRequestAt;
            if (occupied || (recent && now.getTime()-recent.getTime()<MANUAL_DETAIL_WINDOW_MS)) {
                return {ok:false,message:'Один ручний запит уже опрацьовується або надісланий нещодавно. Спробуйте пізніше.'} as const;
            }
            const inserted = await tx.backgroundSyncDetail.createMany({data:[{companyId,guid,requestedBy:access.userId,requestedAt:now,
                priorityDay,retryAt:now}],skipDuplicates:true});
            if (!inserted.count) return {ok:true,status:'already-queued'} as const;
            await tx.backgroundSyncState.update({where:{companyId},data:{lastManualDetailRequestAt:now}});
            await tx.backgroundSyncState.updateMany({where:{companyId,blockedReason:null,nextRunAt:null},data:{nextRunAt:now}});
            return {ok:true,status:'queued'} as const;
        },{isolationLevel:'ReadCommitted'});
    } catch { return notAvailable; }
}
