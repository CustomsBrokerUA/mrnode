'use server';

import { localAliasMutationGuardEnabled } from "@/lib/local-alias-mutation-guard";
import { readLocalAliasTarget } from "@/lib/local-alias-read-pilot";
import { db } from "@/lib/db";
import { archiveVisibleDeclaration } from "@/lib/archive-visibility";
import type { Prisma } from "@prisma/client";
import { readMultiCompanyDashboardRows, readMultiCompanyPeriodTotals, type MultiCompanyArchiveScope } from "@/lib/multi-company-archive";
import { auth } from "@/auth";
import { isReportDatesFiltersPilot } from "@/lib/report-dates-filters-pilot";
import { getReportPresetDates, getReportTrends, isReportDayKey, isReportPreset, type ReportPreset } from "@/lib/report-periods";
import {
    getCachedCompanyStatistics,
    setCachedCompanyStatistics
} from "@/lib/statistics-cache";

async function getShowEeDeclarationsForCompany(companyId: string): Promise<boolean> {
    try {
        const company = await db.company.findUnique({
            where: { id: companyId },
            select: { syncSettings: true }
        });
        return (company?.syncSettings as any)?.showEeDeclarations === true;
    } catch {
        return false;
    }
}

function declarationDateWhere(filter: Prisma.DateTimeFilter): Prisma.DeclarationWhereInput {
    return {
        OR: [{ date: filter }, { summary: { registeredDate: filter } }],
    };
}

export async function getDeclarationById(id: string) {
    const session = await auth();
    if (!session?.user?.email) return null;

    const localAliasRead=localAliasMutationGuardEnabled();
    if (localAliasRead && !session.user.id) return null;
    const target=await readLocalAliasTarget(id,{id:session.user.id,email:session.user.email});
    const declaration = await db.declaration.findFirst({
        where: {
            id: target?.id ?? id,
            ...(target ? {companyId:target.companyId} : {}),
            ...archiveVisibleDeclaration,
            company: {
                userCompanies: {
                    some: {
                        ...((localAliasRead||target) ? {userId:session.user.id} : {}),
                        isActive: true,
                        user: {
                            email: session.user.email
                        }
                    }
                },
                deletedAt: null,
                ...((localAliasRead||target) ? {isActive:true} : {}),
            }
        }
    });

    return declaration;
}

export async function getDashboardAnalytics(params?: {
    companyIds?: string[];
    dateFrom?: string;
    dateTo?: string;
    preset?: ReportPreset;
}) {
    const session = await auth();
    if (!session?.user?.email) return null;

    const { companyIds, preset } = params || {};
    const { getActiveCompanyWithAccess, filterAllowedCompanyIds } = await import("@/lib/company-access");
    const access = await getActiveCompanyWithAccess();

    if (!access.success || !access.companyId) {
        return null;
    }

    let targetCompanyIds = [access.companyId];
    if (companyIds !== undefined) {
        if (!Array.isArray(companyIds) || companyIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim())) return null;
        if (companyIds.length > 0) {
            const requested = [...new Set(companyIds)];
            const allowed = new Set(await filterAllowedCompanyIds(requested));
            // Do not render a partial overview as though every selected company was included.
            if (!requested.every(id => allowed.has(id))) return null;
            targetCompanyIds = requested;
        }
    }

    const comparisonPilot = await isReportDatesFiltersPilot(targetCompanyIds);
    const selectedDates = comparisonPilot && isReportPreset(preset) ? getReportPresetDates(preset) : params;
    const { dateFrom, dateTo: requestedDateTo } = selectedDates ?? {};
    // Only a calendar input names the whole day. Precise timestamps are unchanged.
    const dateOnly = isReportDayKey(requestedDateTo);
    const dateTo = dateOnly && comparisonPilot
        ? `${requestedDateTo}T23:59:59.999Z`
        : requestedDateTo;

    // Use active company settings for EE visibility (single toggle for current context)
    const showEeDeclarations = await getShowEeDeclarationsForCompany(access.companyId);

    const eeExcludeClause = showEeDeclarations
        ? {}
        : {
            NOT: {
                summary: {
                    declarationType: {
                        endsWith: 'ЕЕ'
                    }
                }
            }
        };

    const cacheKey = `${targetCompanyIds[0]}_${showEeDeclarations ? 'ee1' : 'ee0'}${comparisonPilot ? '_comparison_pilot' : ''}`;

    // Try to get cached statistics only for default load
    if (!companyIds && !dateFrom && !dateTo && targetCompanyIds.length === 1) {
        const cached = getCachedCompanyStatistics(cacheKey);
        if (cached) return cached;
    }

    const selectionScope: Prisma.DeclarationWhereInput = {
        companyId: targetCompanyIds.length === 1
            ? targetCompanyIds[0]
            : { in: targetCompanyIds },
        ...eeExcludeClause,
        ...archiveVisibleDeclaration,
    };

    const where: Prisma.DeclarationWhereInput = {
        ...selectionScope,
        ...((dateFrom || dateTo) && declarationDateWhere({
            ...(dateFrom && { gte: new Date(dateFrom) }),
            ...(dateTo && { lte: new Date(dateTo) }),
        })),
    };

    const multi = new Set(targetCompanyIds).size > 1
        ? { companyIds: targetCompanyIds, activeCompanyId: access.companyId, email: session.user.email, showEeDeclarations }
        : null;
    const multiRows = multi ? await readMultiCompanyDashboardRows(multi, {
        from: dateFrom ? new Date(dateFrom) : undefined,
        to: dateTo ? new Date(dateTo) : undefined,
    }) : null;

    // Use the same winning declaration for totals, trends and top lists.
    // Preserve the existing single-company database aggregate.
    const [statsAggregate, totalCount] = multiRows
        ? [{
            _sum: multiRows.reduce((totals, row) => ({
                customsValue: totals.customsValue + (row.customsValue ?? 0),
                invoiceValueUah: totals.invoiceValueUah + (row.invoiceValueUah ?? 0),
                totalItems: totals.totalItems + (row.totalItems ?? 0),
            }), { customsValue: 0, invoiceValueUah: 0, totalItems: 0 }),
        }, multiRows.length]
        : await Promise.all([
            db.declarationSummary.aggregate({
                _sum: {
                    customsValue: true,
                    invoiceValueUah: true,
                    totalItems: true,
                },
                where: {
                    declaration: where
                }
            }),
            db.declaration.count({ where })
        ]);

    const totalCustomsValue = statsAggregate._sum.customsValue || 0;
    const totalInvoiceValueUah = statsAggregate._sum.invoiceValueUah || 0;
    const totalItems = statsAggregate._sum.totalItems || 0;
    const avgCustomsValue = totalCount > 0 ? totalCustomsValue / totalCount : 0;

    const declarations = multiRows ? multiRows.map(row => ({
        id: row.id, date: row.date, senderName: row.headerSender, recipientName: row.headerRecipient,
        summary: {
            customsOffice: row.customsOffice, declarationType: row.declarationType,
            registeredDate: row.registeredDate, customsValue: row.customsValue,
            senderName: row.senderName, recipientName: row.recipientName,
        },
    })) : await db.declaration.findMany({
        where,
        select: {
            id: true,
            date: true,
            senderName: true,
            recipientName: true,
            summary: {
                select: {
                    customsOffice: true,
                    declarationType: true,
                    registeredDate: true,
                    customsValue: true,
                    senderName: true,
                    recipientName: true,
                }
            }
        },
        orderBy: { date: 'desc' }
    });

    // Calculate trends
    const pilotTrends = comparisonPilot ? getReportTrends(declarations, dateFrom, dateTo) : null;
    const trends = pilotTrends?.points ?? calculateTrends(declarations, dateFrom, dateTo);

    // Top lists
    const topConsignors = calculateTopList(declarations, 'senderName');
    const topConsignees = calculateTopList(declarations, 'recipientName');
    const topCustomsOffices = calculateTopList(declarations, 'customsOffice');
    const topDeclarationTypes = calculateTopList(declarations, 'declarationType');

    const currentStats = { count: totalCount, value: totalCustomsValue };
    const comparison = comparisonPilot
        ? await calculateLikeForLikeComparison(currentStats, selectionScope, dateFrom, dateTo, dateOnly)
        : await calculateLegacyComparison(currentStats, dateFrom, dateTo, targetCompanyIds, multi);

    const analytics = {
        total: totalCount,
        totalCustomsValue,
        totalInvoiceValueUah,
        avgCustomsValue,
        customsAveragePilot: comparisonPilot,
        totalItems,
        trends,
        trendScope: pilotTrends ? (dateFrom || dateTo ? "selected" as const : "recent30" as const) : undefined,
        trendCadence: pilotTrends?.cadence,
        topConsignors,
        topConsignees,
        topCustomsOffices,
        topDeclarationTypes,
        comparison,
    };

    // Cache for default view only
    if (!companyIds && !dateFrom && !dateTo && targetCompanyIds.length === 1) {
        setCachedCompanyStatistics(cacheKey, analytics);
    }

    return analytics;
}

/**
 * Розраховує тренди за період (по днях).
 */
function calculateTrends(declarations: any[], dateFrom?: string, dateTo?: string) {
    const trendsMap = new Map<string, { count: number; customsValue: number }>();

    const end = dateTo ? new Date(dateTo) : new Date();
    const start = dateFrom ? new Date(dateFrom) : new Date(new Date().setDate(end.getDate() - 30));

    const normalizedStart = new Date(start);
    normalizedStart.setHours(0, 0, 0, 0);
    const normalizedEnd = new Date(end);
    normalizedEnd.setHours(23, 59, 59, 999);

    const diffTime = Math.abs(normalizedEnd.getTime() - normalizedStart.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    // Adaptive grouping: by month if more than 90 days
    const isMonthly = diffDays > 90;

    if (isMonthly) {
        // Initialize months in range
        let current = new Date(normalizedStart.getFullYear(), normalizedStart.getMonth(), 1);
        const limit = new Date(normalizedEnd.getFullYear(), normalizedEnd.getMonth(), 1);

        while (current <= limit) {
            const dateKey = current.toISOString().split('T')[0]; // YYYY-MM-01
            trendsMap.set(dateKey, { count: 0, customsValue: 0 });
            current.setMonth(current.getMonth() + 1);
        }
    } else {
        // Initialize days in range
        for (let i = 0; i < diffDays; i++) {
            const date = new Date(normalizedStart);
            date.setDate(date.getDate() + i);
            const dateKey = date.toISOString().split('T')[0];
            trendsMap.set(dateKey, { count: 0, customsValue: 0 });
        }
    }

    // Fill with actual data
    declarations.forEach((d) => {
        const declarationDate = d.summary?.registeredDate
            ? new Date(d.summary.registeredDate)
            : null;

        if (declarationDate) {
            let dateKey: string;
            if (isMonthly) {
                // Use 1st day of the month as key
                const monthDate = new Date(declarationDate.getFullYear(), declarationDate.getMonth(), 1);
                dateKey = monthDate.toISOString().split('T')[0];
            } else {
                declarationDate.setHours(0, 0, 0, 0);
                dateKey = declarationDate.toISOString().split('T')[0];
            }

            const trend = trendsMap.get(dateKey);
            if (trend) {
                trend.count++;
                trend.customsValue += d.summary?.customsValue || 0;
            }
        }
    });

    return Array.from(trendsMap.entries())
        .map(([date, data]) => ({
            date,
            ...data,
        }))
        .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Розраховує топ-10 список за полем.
 */
function calculateTopList(
    declarations: any[],
    field: 'senderName' | 'recipientName' | 'customsOffice' | 'declarationType'
) {
    const map = new Map<string, { count: number; totalValue: number }>();

    declarations.forEach((d) => {
        let value: string | null = null;

        if (field === 'senderName') {
            value = d.senderName || d.summary?.senderName || null;
        } else if (field === 'recipientName') {
            value = d.recipientName || d.summary?.recipientName || null;
        } else if (field === 'customsOffice') {
            value = d.summary?.customsOffice || null;
        } else if (field === 'declarationType') {
            value = d.summary?.declarationType || null;
        }

        if (value && value.trim() && value !== '---' && value !== 'N/A') {
            const existing = map.get(value) || { count: 0, totalValue: 0 };
            const customsValue = d.summary?.customsValue || 0;
            map.set(value, {
                count: existing.count + 1,
                totalValue: existing.totalValue + customsValue,
            });
        }
    });

    if (field === 'customsOffice') {
        return Array.from(map.entries())
            .map(([office, data]) => ({ office, ...data }))
            .sort((a, b) => b.totalValue - a.totalValue) // Sort by value usually better
            .slice(0, 10);
    } else if (field === 'declarationType') {
        return Array.from(map.entries())
            .map(([type, data]) => ({ type, ...data }))
            .sort((a, b) => b.totalValue - a.totalValue)
            .slice(0, 10);
    } else {
        return Array.from(map.entries())
            .map(([name, data]) => ({ name, ...data }))
            .sort((a, b) => b.totalValue - a.totalValue)
            .slice(0, 10);
    }
}

async function calculateLikeForLikeComparison(
    current: { count: number; value: number },
    scope: Prisma.DeclarationWhereInput,
    dateFrom: string | undefined,
    dateTo: string | undefined,
    dateOnly: boolean,
) {
    // Do not compare all-time or open-ended totals with an arbitrary month.
    if (!dateFrom || !dateTo) return null;
    const start = new Date(dateFrom).getTime();
    const end = new Date(dateTo).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;

    // Both endpoints are inclusive. The immediately preceding window contains
    // exactly the same number of milliseconds with no gap or overlap.
    const prevEnd = new Date(start - 1);
    const prevStart = new Date(start - 1 - (end - start));
    const previousWhere = {
        ...scope,
        ...declarationDateWhere({ gte: prevStart, lte: prevEnd }),
    };
    const [lastPeriodCount, previous] = await Promise.all([
        db.declaration.count({ where: previousWhere }),
        db.declarationSummary.aggregate({
            _sum: { customsValue: true },
            where: { declaration: previousWhere },
        }),
    ]);
    const lastPeriodValue = previous._sum.customsValue || 0;
    const percent = (next: number, baseline: number) =>
        baseline > 0 ? Math.round(((next - baseline) / baseline) * 100) : null;
    return {
        thisPeriodCount: current.count,
        lastPeriodCount,
        countChange: percent(current.count, lastPeriodCount),
        thisPeriodValue: current.value,
        lastPeriodValue,
        valueChange: percent(current.value, lastPeriodValue),
        periods: {
            current: { from: new Date(start).toISOString(), to: new Date(end).toISOString() },
            previous: { from: prevStart.toISOString(), to: prevEnd.toISOString() },
            dateOnly,
        },
    };
}

/** Preserve the existing card outside the single-company pilot. */
async function calculateLegacyComparison(
    currentStats: { count: number; value: number },
    dateFrom?: string,
    dateTo?: string,
    targetCompanyIds: string[] = [],
    multi: MultiCompanyArchiveScope | null = null,
) {
    const end = dateTo ? new Date(dateTo) : new Date();
    const start = dateFrom ? new Date(dateFrom) : new Date(new Date().setDate(end.getDate() - 30));

    const diffTime = Math.abs(end.getTime() - start.getTime());

    // Previous period of same duration
    const prevEnd = new Date(start.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - diffTime);

    // OPTIMIZATION: Use aggregate for previous period too
    const priorMulti = multi ? await readMultiCompanyPeriodTotals(
        { ...multi, showEeDeclarations: true },
        { from: prevStart, to: prevEnd, registeredOnly: true },
    ) : null;
    const prevStats = priorMulti
        ? { _count: priorMulti.total, _sum: { customsValue: priorMulti.totalCustomsValue } }
        : await db.declarationSummary.aggregate({
            _count: true,
            _sum: {
                customsValue: true
            },
            where: {
                declaration: {
                    companyId: targetCompanyIds.length === 1
                        ? targetCompanyIds[0]
                        : { in: targetCompanyIds },
                    ...archiveVisibleDeclaration,
                },
                registeredDate: {
                    gte: prevStart,
                    lte: prevEnd,
                }
            }
        });

    const thisPeriodCount = currentStats.count;
    const lastPeriodCount = prevStats._count || 0;
    const countChange = lastPeriodCount > 0
        ? Math.round(((thisPeriodCount - lastPeriodCount) / lastPeriodCount) * 100)
        : 0;

    const thisPeriodValue = currentStats.value;
    const lastPeriodValue = prevStats._sum.customsValue || 0;
    const valueChange = lastPeriodValue > 0
        ? Math.round(((thisPeriodValue - lastPeriodValue) / lastPeriodValue) * 100)
        : 0;

    return {
        thisPeriodCount,
        lastPeriodCount,
        countChange,
        thisPeriodValue,
        lastPeriodValue,
        valueChange,
    };
}
