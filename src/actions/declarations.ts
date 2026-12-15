'use server';

import { auth } from "@/auth";
import { readLocalAliasHiddenIds } from "@/lib/local-alias-read-pilot";
import { db } from "@/lib/db";
import { isReportDatesFiltersPilot } from "@/lib/report-dates-filters-pilot";
import { getArchiveDayBound } from "@/lib/report-periods";
import { getArchivePartySummaryFilters } from "@/lib/archive-party-filters";
import { archiveVisibleDeclaration, archiveVisibleSql } from "@/lib/archive-visibility";
import { Prisma } from "@prisma/client";
import { multiCompanyHydrationFilter, readMultiCompanyArchivePage, readMultiCompanyArchiveStatistics } from "@/lib/multi-company-archive";
import { revalidatePath } from "next/cache";
import iconv from "iconv-lite";
import crypto from "crypto";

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

export async function getDeclarations() {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return [];
    }

    const { getActiveCompanyWithAccess } = await import("@/lib/company-access");
    const access = await getActiveCompanyWithAccess();
    // Resolve effective active companyId in the same way as getDeclarationsPaginated
    // to prevent SSR/client refetch mismatches.
    let effectiveCompanyId: string | null = access.success && access.companyId ? access.companyId : null;
    if (!effectiveCompanyId) {
        try {
            const activeLink = await db.userCompany.findFirst({
                where: {
                    user: { email: session.user.email },
                    isActive: true,
                    company: { deletedAt: null },
                },
                select: { companyId: true },
            });
            effectiveCompanyId = activeLink?.companyId || null;
        } catch {
            effectiveCompanyId = null;
        }
    }

    if (!effectiveCompanyId) {
        return [];
    }

    const showEeDeclarations = await getShowEeDeclarationsForCompany(effectiveCompanyId);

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

    const pilot = await readLocalAliasHiddenIds(session.user.email, [effectiveCompanyId]);
    const declarations = await db.declaration.findMany({
        where: {
            companyId: effectiveCompanyId,
            ...(pilot ? { id: { notIn: pilot } } : {}),
            ...eeExcludeClause,
            ...archiveVisibleDeclaration,
        },
        select: {
            id: true,
            customsId: true,
            mrn: true,
            status: true,
            date: true,
            updatedAt: true,
            companyId: true,
            summary: true,
            hsCodes: {
                select: {
                    hsCode: true
                }
            }
        } as any,
        orderBy: {
            date: 'desc'
        },
        take: Number(process.env.ARCHIVE_MAX_DECLARATIONS || 500),
    });

    return declarations.map((d: any) => ({ ...d, xmlData: null }));
}

/**
 * Get paginated declarations with filtering and sorting (server-side)
 * 
 * @param page - Current page (1-based)
 * @param pageSize - Number of items per page
 * @param filters - Filter options
 * @param sortColumn - Column to sort by
 * @param sortDirection - Sort direction ('asc' | 'desc')
 * @param activeTab - Active tab ('list60' | 'list61') - affects which data to load
 * @param companyIds - Optional array of company IDs to filter by (for multi-company view)
 * @returns Paginated declarations with total count
 */
export async function getDeclarationsPaginated(
    page: number = 1,
    pageSize: number = 20,
    filters: {
        dateFrom?: string;
        dateTo?: string;
        customsOffice?: string;
        currency?: string;
        consignor?: string;
        consignee?: string;
        representative?: string;
        carrier?: string;
        bank?: string;
        contractHolder?: string;
        hsCode?: string;
        declarationType?: string;
        searchTerm?: string;
    } = {},
    sortColumn: string | null = null,
    sortDirection: 'asc' | 'desc' = 'desc',
    activeTab: 'list60' | 'list61' = 'list60',
    companyIds?: string[]
) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { declarations: [], total: 0, page, pageSize, totalPages: 0 };
    }

    // Використовувати activeCompanyId замість user.company
    const { getActiveCompanyWithAccess, filterAllowedCompanyIds } = await import("@/lib/company-access");
    const access = await getActiveCompanyWithAccess();

    // Fallback: if active company isn't resolved by helper (e.g. session missing activeCompanyId),
    // determine it via relation query (same principle as getDeclarations()).
    let effectiveCompanyId: string | null = access.success && access.companyId ? access.companyId : null;
    if (!effectiveCompanyId) {
        try {
            const activeLink = await db.userCompany.findFirst({
                where: {
                    user: { email: session.user.email },
                    isActive: true,
                    company: { deletedAt: null },
                },
                select: { companyId: true },
            });
            effectiveCompanyId = activeLink?.companyId || null;
        } catch {
            effectiveCompanyId = null;
        }
    }

    if (!effectiveCompanyId) {
        return { declarations: [], total: 0, page, pageSize, totalPages: 0 };
    }

    const showEeDeclarations = await getShowEeDeclarationsForCompany(effectiveCompanyId);

    // Determine which companies to query
    let targetCompanyIds: string[];

    if (companyIds && companyIds.length > 0) {
        const allowedIds = await filterAllowedCompanyIds(companyIds);

        if (allowedIds.length === 0) {
            return { declarations: [], total: 0, page, pageSize, totalPages: 0 };
        }

        targetCompanyIds = allowedIds;
    } else {
        // Default to active company only
        targetCompanyIds = [effectiveCompanyId];
    }

    const pilot = await readLocalAliasHiddenIds(session.user.email,targetCompanyIds);
    // Build where clause for filtering
    const where: any = {
        companyId: targetCompanyIds.length === 1
            ? targetCompanyIds[0]
            : { in: targetCompanyIds }
    };

    // Build AND array for complex filters
    if (pilot) where.id = { notIn: pilot };
    const andConditions: any[] = [archiveVisibleDeclaration];

    if (!showEeDeclarations) {
        andConditions.push({
            NOT: {
                summary: {
                    declarationType: {
                        endsWith: 'ЕЕ'
                    }
                }
            }
        });
    }

    // Date range filter - check both date and summary.registeredDate
    const fixedCalendar = Boolean((filters.dateFrom || filters.dateTo) && await isReportDatesFiltersPilot(targetCompanyIds));
    if (filters.dateFrom || filters.dateTo) {
        const dateFilter: any = {};
        const summaryDateFilter: any = {};

        if (filters.dateFrom) {
            const fromDate = getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
            dateFilter.gte = fromDate;
            summaryDateFilter.gte = fromDate;
        }
        if (filters.dateTo) {
            const toDate = getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
            dateFilter.lte = toDate;
            summaryDateFilter.lte = toDate;
        }

        // Use OR to match either date or summary.registeredDate
        andConditions.push({
            OR: [
                { date: dateFilter },
                { summary: { registeredDate: summaryDateFilter } }
            ]
        });
    }

    // Build summary filters
    const summaryFilters: any = getArchivePartySummaryFilters(filters);

    // Customs office filter (from summary)
    if (filters.customsOffice) {
        summaryFilters.customsOffice = {
            contains: filters.customsOffice,
            mode: 'insensitive' as const
        };
    }

    // Currency filter (from summary)
    if (filters.currency && filters.currency !== 'all') {
        andConditions.push({
            OR: [
                { summary: { currency: filters.currency } },
                { summary: { invoiceCurrency: filters.currency } }
            ]
        });
    }

    // Consignor filter (from summary)
    if (filters.consignor) {
        summaryFilters.senderName = {
            contains: filters.consignor,
            mode: 'insensitive' as const
        };
    }

    // Consignee filter (from summary)
    if (filters.consignee) {
        summaryFilters.recipientName = {
            contains: filters.consignee,
            mode: 'insensitive' as const
        };
    }

    // Contract holder filter (from summary)
    if (filters.contractHolder) {
        summaryFilters.contractHolder = {
            contains: filters.contractHolder,
            mode: 'insensitive' as const
        };
    }

    // HS code filter (relation)
    if (filters.hsCode) {
        andConditions.push({
            hsCodes: {
                some: {
                    hsCode: {
                        contains: filters.hsCode,
                        mode: 'insensitive' as const
                    }
                }
            }
        });
    }

    // Declaration type filter (from summary)
    if (filters.declarationType) {
        const types = filters.declarationType.split(',').map(t => t.trim()).filter(Boolean);
        if (types.length > 0) {
            summaryFilters.declarationType = {
                in: types
            };
        }
    }

    // Add summary filters if any
    if (Object.keys(summaryFilters).length > 0) {
        andConditions.push({
            summary: summaryFilters
        });
    }

    // Search term filter (MRN, customsId)
    if (filters.searchTerm) {
        const searchTerm = filters.searchTerm.trim();
        andConditions.push({
            OR: [
                { mrn: { contains: searchTerm, mode: 'insensitive' as const } },
                { customsId: { contains: searchTerm, mode: 'insensitive' as const } },
                { summary: { senderName: { contains: searchTerm, mode: 'insensitive' as const } } },
                { summary: { recipientName: { contains: searchTerm, mode: 'insensitive' as const } } },
                { summary: { contractHolder: { contains: searchTerm, mode: 'insensitive' as const } } },
                { summary: { customsOffice: { contains: searchTerm, mode: 'insensitive' as const } } },
                { summary: { declarationType: { contains: searchTerm, mode: 'insensitive' as const } } }
            ]
        });
    }

    // Combine all conditions with AND
    if (andConditions.length > 0) {
        const companyFilter = targetCompanyIds.length === 1
            ? { companyId: targetCompanyIds[0] }
            : { companyId: { in: targetCompanyIds } };

        where.AND = [
            companyFilter,
            ...andConditions
        ];
        delete where.companyId;
    }

    // Build orderBy clause
    let orderBy: Prisma.DeclarationOrderByWithRelationInput | Prisma.DeclarationOrderByWithRelationInput[] = { date: 'desc' };

    if (sortColumn) {
        switch (sortColumn) {
            case 'mdNumber':
                orderBy = { mrn: sortDirection };
                break;
            case 'registeredDate':
                // Sort by summary.registeredDate if available, otherwise by date
                orderBy = [
                    { summary: { registeredDate: sortDirection } },
                    { date: sortDirection }
                ];
                break;
            case 'status':
                orderBy = { status: sortDirection };
                break;
            case 'type':
                orderBy = { summary: { declarationType: sortDirection } };
                break;
            case 'consignor':
                orderBy = { summary: { senderName: sortDirection } };
                break;
            case 'consignee':
                orderBy = { summary: { recipientName: sortDirection } };
                break;
            case 'invoiceValue':
                orderBy = { summary: { invoiceValueUah: sortDirection } };
                break;
            case 'goodsCount':
                orderBy = { summary: { totalItems: sortDirection } };
                break;
            default:
                orderBy = { date: sortDirection };
        }
    }

    // A unique last key makes offset pagination stable for otherwise tied rows.
    // Preserve the existing primary/secondary sort and append only the tie-break.
    const stableOrderBy: Prisma.DeclarationOrderByWithRelationInput[] = [
        ...(Array.isArray(orderBy) ? orderBy : [orderBy]),
        { id: 'asc' },
    ];
    const skip = (page - 1) * pageSize;

    const select = {
        id: true,
        customsId: true,
        mrn: true,
        status: true,
        date: true,
        updatedAt: true,
        companyId: true,
        // xmlData is heavy; we need it mostly for list60 parsing.
        xmlData: activeTab === 'list60',
        summary: activeTab === 'list61' || !!filters.customsOffice || !!filters.currency ||
            !!filters.consignor || !!filters.consignee || !!filters.representative || !!filters.carrier || !!filters.bank ||
            !!filters.contractHolder || !!filters.declarationType ||
            sortColumn === 'type' || sortColumn === 'consignor' ||
            sortColumn === 'consignee' || sortColumn === 'invoiceValue' ||
            sortColumn === 'goodsCount' || sortColumn === 'registeredDate',
        hsCodes: activeTab === 'list61' || !!filters.hsCode ? {
            select: {
                hsCode: true
            }
        } : false,
    } satisfies Prisma.DeclarationSelect;
    const multi = new Set(targetCompanyIds).size > 1
        ? { companyIds: targetCompanyIds, activeCompanyId: effectiveCompanyId, email: session.user.email, showEeDeclarations, localAliasExcluded:pilot }
        : null;
    let total: number;
    let declarations;
    if (multi) {
        const result = await readMultiCompanyArchivePage(multi, filters, fixedCalendar, sortColumn, sortDirection, skip, pageSize);
        total = result.total;
        const rows = result.ids.length > 0 ? await db.declaration.findMany({
            where: { ...multiCompanyHydrationFilter(multi), id: { in: result.ids } }, select,
        }) : [];
        const byId = new Map(rows.map(row => [row.id, row]));
        declarations = result.ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
    } else {
        [total, declarations] = await Promise.all([
            db.declaration.count({ where }),
            db.declaration.findMany({ where, skip, take: pageSize, orderBy: stableOrderBy, select }),
        ]);
    }

    const totalPages = Math.ceil(total / pageSize);

    return {
        declarations,
        total,
        page,
        pageSize,
        totalPages
    };
}

/**
 * Get archive statistics with filtering (server-side)
 * Calculates statistics for all declarations matching filters, not just current page
 * 
 * @param filters - Filter options (same as getDeclarationsPaginated)
 * @param activeTab - Active tab ('list60' | 'list61')
 * @returns Statistics object
 */
export async function getArchiveStatistics(
    filters: {
        dateFrom?: string;
        dateTo?: string;
        customsOffice?: string;
        currency?: string;
        consignor?: string;
        consignee?: string;
        representative?: string;
        carrier?: string;
        bank?: string;
        contractHolder?: string;
        hsCode?: string;
        declarationType?: string;
        searchTerm?: string;
    } = {},
    activeTab: 'list60' | 'list61' = 'list60',
    companyIds?: string[]
) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return null;
    }

    // Використовувати activeCompanyId замість user.company
    const { getActiveCompanyWithAccess, filterAllowedCompanyIds } = await import("@/lib/company-access");
    const access = await getActiveCompanyWithAccess();

    if (!access.success || !access.companyId) {
        return null;
    }

    const showEeDeclarations = await getShowEeDeclarationsForCompany(access.companyId);

    // Determine which companies to query
    let targetCompanyIds: string[];

    if (companyIds && companyIds.length > 0) {
        const allowedIds = await filterAllowedCompanyIds(companyIds);

        if (allowedIds.length === 0) {
            return null;
        }

        targetCompanyIds = allowedIds;
    } else {
        // Default to active company only
        targetCompanyIds = [access.companyId];
    }

    // Build where clause
    const where: any = {
        companyId: targetCompanyIds.length === 1
            ? targetCompanyIds[0]
            : { in: targetCompanyIds }
    };

    const baseDeclarationWhere: any = {
        companyId: targetCompanyIds.length === 1
            ? targetCompanyIds[0]
            : { in: targetCompanyIds }
    };

    const pilot = await readLocalAliasHiddenIds(session.user.email, targetCompanyIds);
    if (pilot) {
        where.id = { notIn: pilot };
        baseDeclarationWhere.id = { notIn: pilot };
    }
    const andConditions: any[] = [archiveVisibleDeclaration];

    if (!showEeDeclarations) {
        andConditions.push({
            NOT: {
                summary: {
                    declarationType: {
                        endsWith: 'ЕЕ'
                    }
                }
            }
        });
    }

    // Date range filter
    const fixedCalendar = Boolean((filters.dateFrom || filters.dateTo) && await isReportDatesFiltersPilot(targetCompanyIds));
    if (new Set(targetCompanyIds).size > 1) {
        // Do not reuse the legacy statistics cache for delegated access.
        return readMultiCompanyArchiveStatistics({
            companyIds: targetCompanyIds, activeCompanyId: access.companyId,
            email: session.user.email, showEeDeclarations, localAliasExcluded:pilot,
        }, filters, fixedCalendar);
    }
    if (filters.dateFrom || filters.dateTo) {
        const dateFilter: any = {};
        const summaryDateFilter: any = {};

        if (filters.dateFrom) {
            const fromDate = getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
            dateFilter.gte = fromDate;
            summaryDateFilter.gte = fromDate;
        }
        if (filters.dateTo) {
            const toDate = getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
            dateFilter.lte = toDate;
            summaryDateFilter.lte = toDate;
        }

        andConditions.push({
            OR: [
                { date: dateFilter },
                { summary: { registeredDate: summaryDateFilter } }
            ]
        });
    }

    // Build summary filters
    const summaryFilters: any = {};

    if (filters.customsOffice) {
        summaryFilters.customsOffice = {
            contains: filters.customsOffice,
            mode: 'insensitive' as const
        };
    }

    if (filters.currency && filters.currency !== 'all') {
        andConditions.push({
            OR: [
                { summary: { currency: filters.currency } },
                { summary: { invoiceCurrency: filters.currency } }
            ]
        });
    }

    if (filters.consignor) {
        summaryFilters.senderName = {
            contains: filters.consignor,
            mode: 'insensitive' as const
        };
    }

    if (filters.consignee) {
        summaryFilters.recipientName = {
            contains: filters.consignee,
            mode: 'insensitive' as const
        };
    }

    if (filters.declarationType) {
        const types = filters.declarationType.split(',').map(t => t.trim()).filter(Boolean);
        if (types.length > 0) {
            summaryFilters.declarationType = {
                in: types
            };
        }
    }

    if (Object.keys(summaryFilters).length > 0) {
        andConditions.push({
            summary: summaryFilters
        });
    }

    if (filters.searchTerm) {
        const searchTerm = filters.searchTerm.trim();
        andConditions.push({
            OR: [
                { mrn: { contains: searchTerm, mode: 'insensitive' as const } },
                { customsId: { contains: searchTerm, mode: 'insensitive' as const } }
            ]
        });
    }

    if (andConditions.length > 0) {
        const companyFilter = targetCompanyIds.length === 1
            ? { companyId: targetCompanyIds[0] }
            : { companyId: { in: targetCompanyIds } };

        where.AND = [
            companyFilter,
            ...andConditions
        ];
        delete where.companyId;
    }

    const datesFiltersPilot = Boolean(fixedCalendar && filters.currency && filters.currency !== 'all');

    // Try to get cached statistics first
    // Create unique cache key based on filters, tab and companyIds
    const { getCachedArchiveStatistics, setCachedArchiveStatistics } = await import("@/lib/statistics-cache");
    const filtersKey = JSON.stringify({ filters, companyIds: targetCompanyIds, showEeDeclarations, fixtureExcluded:pilot });
    const cacheHash = crypto.createHash('sha256').update(filtersKey).digest('hex');
    const cacheKey = `stats_archive_${activeTab}_${cacheHash}${fixedCalendar ? "_calendar_pilot" : ""}`;
    const cached = getCachedArchiveStatistics(cacheKey);
    if (cached) {
        return cached;
    }

    // IMPORTANT: For DeclarationSummary aggregation we must apply summary field filters
    // directly on DeclarationSummary (not nested via Declaration.where.summary),
    // otherwise groupBy/aggregate won't match the filtered list.
    const summaryWhere: any = {
        declaration: { ...baseDeclarationWhere, ...archiveVisibleDeclaration },
    };

    if (!showEeDeclarations) {
        summaryWhere.NOT = { declarationType: { endsWith: 'ЕЕ' } };
    }

    // Apply summary-field filters directly
    if (filters.customsOffice) {
        summaryWhere.customsOffice = { contains: filters.customsOffice, mode: 'insensitive' as const };
    }

    if (filters.currency && filters.currency !== 'all') {
        const currencyMatch = [
            { currency: filters.currency },
            { invoiceCurrency: filters.currency },
        ];
        if (datesFiltersPilot) {
            summaryWhere.AND = [{ OR: currencyMatch }];
        } else {
            summaryWhere.OR = currencyMatch;
        }
    }

    if (filters.consignor) {
        summaryWhere.senderName = { contains: filters.consignor, mode: 'insensitive' as const };
    }

    if (filters.consignee) {
        summaryWhere.recipientName = { contains: filters.consignee, mode: 'insensitive' as const };
    }

    if (filters.representative) {
        summaryWhere.representativeName = { contains: filters.representative, mode: 'insensitive' as const };
    }

    if (filters.carrier) {
        summaryWhere.carrierName = { contains: filters.carrier, mode: 'insensitive' as const };
    }

    if (filters.bank) {
        summaryWhere.bankName = { contains: filters.bank, mode: 'insensitive' as const };
    }

    if (filters.contractHolder) {
        summaryWhere.contractHolder = { contains: filters.contractHolder, mode: 'insensitive' as const };
    }

    if (filters.declarationType) {
        const types = filters.declarationType.split(',').map(t => t.trim()).filter(Boolean);
        if (types.length > 0) {
            summaryWhere.declarationType = { in: types };
        }
    }

    if (filters.dateFrom || filters.dateTo) {
        const dateFilter: any = {};
        const summaryDateFilter: any = {};

        if (filters.dateFrom) {
            const fromDate = getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
            dateFilter.gte = fromDate;
            summaryDateFilter.gte = fromDate;
        }
        if (filters.dateTo) {
            const toDate = getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
            dateFilter.lte = toDate;
            summaryDateFilter.lte = toDate;
        }

        summaryWhere.OR = [
            ...(summaryWhere.OR ?? []),
            { declaration: { date: dateFilter } },
            { registeredDate: summaryDateFilter },
        ];
    }

    if (filters.searchTerm) {
        const searchTerm = filters.searchTerm.trim();

        const existingAnd = Array.isArray(summaryWhere.AND) ? summaryWhere.AND : [];
        summaryWhere.AND = [
            ...existingAnd,
            {
                OR: [
                    { declaration: { mrn: { contains: searchTerm, mode: 'insensitive' as const } } },
                    { declaration: { customsId: { contains: searchTerm, mode: 'insensitive' as const } } },
                    { senderName: { contains: searchTerm, mode: 'insensitive' as const } },
                    { recipientName: { contains: searchTerm, mode: 'insensitive' as const } },
                    { contractHolder: { contains: searchTerm, mode: 'insensitive' as const } },
                    { customsOffice: { contains: searchTerm, mode: 'insensitive' as const } },
                    { declarationType: { contains: searchTerm, mode: 'insensitive' as const } },
                ]
            }
        ];
    }

    if (filters.hsCode) {
        summaryWhere.declaration.hsCodes = {
            some: {
                hsCode: {
                    contains: filters.hsCode,
                    mode: 'insensitive' as const
                }
            }
        };
    }

    const [
        totals,
        statusGroups,
        topConsignors,
        topConsignees,
        topContractHolders,
        topDeclarationTypes,
        topCustomsOffices,
    ] = await Promise.all([
        db.declarationSummary.aggregate({
            where: summaryWhere,
            _count: { _all: true },
            _sum: {
                customsValue: true,
                invoiceValueUah: true,
                totalItems: true,
            },
        }),
        db.declaration.groupBy({
            by: ['status'],
            where,
            _count: { _all: true },
        }),
        db.declarationSummary.groupBy({
            by: ['senderName'],
            where: { AND: [summaryWhere, { senderName: { not: null } }] },
            _count: { senderName: true },
            _sum: { customsValue: true },
            orderBy: { _count: { senderName: 'desc' } },
            take: 10,
        }),
        db.declarationSummary.groupBy({
            by: ['recipientName'],
            where: { AND: [summaryWhere, { recipientName: { not: null } }] },
            _count: { recipientName: true },
            _sum: { customsValue: true },
            orderBy: { _count: { recipientName: 'desc' } },
            take: 10,
        }),
        db.declarationSummary.groupBy({
            by: ['contractHolder'],
            where: { AND: [summaryWhere, { contractHolder: { not: null } }] },
            _count: { contractHolder: true },
            _sum: { customsValue: true },
            orderBy: { _count: { contractHolder: 'desc' } },
            take: 10,
        }),
        db.declarationSummary.groupBy({
            by: ['declarationType'],
            where: { AND: [summaryWhere, { declarationType: { not: null } }] },
            _count: { declarationType: true },
            _sum: { customsValue: true },
            orderBy: { _count: { declarationType: 'desc' } },
            take: 10,
        }),
        db.declarationSummary.groupBy({
            by: ['customsOffice'],
            where: { AND: [summaryWhere, { customsOffice: { not: null } }] },
            _count: { customsOffice: true },
            _sum: { customsValue: true },
            orderBy: { _count: { customsOffice: 'desc' } },
            take: 10,
        }),
    ]);

    const byStatus = {
        CLEARED: 0,
        PROCESSING: 0,
        REJECTED: 0,
    } as Record<'CLEARED' | 'PROCESSING' | 'REJECTED', number>;

    statusGroups.forEach(g => {
        const status = (g as any).status as keyof typeof byStatus;
        if (status in byStatus) {
            byStatus[status] = (g as any)._count?._all ?? 0;
        }
    });

    const companyIdArray = targetCompanyIds;
    const fixtureSql = pilot ? Prisma.sql` AND NOT (d.id = ANY(${pilot}::text[]))` : Prisma.empty;

    const eeSql = showEeDeclarations
        ? Prisma.empty
        : Prisma.sql` AND (ds."declarationType" IS NULL OR ds."declarationType" NOT LIKE ${'%ЕЕ'})`;

    const dateSql = (filters.dateFrom || filters.dateTo)
        ? Prisma.sql` AND (
            (d."date" >= ${filters.dateFrom ? new Date(filters.dateFrom + 'T00:00:00.000Z') : new Date('1970-01-01T00:00:00.000Z')} AND d."date" <= ${filters.dateTo ? new Date(filters.dateTo + 'T23:59:59.999Z') : new Date('2999-12-31T23:59:59.999Z')})
            OR
            (ds."registeredDate" >= ${filters.dateFrom ? new Date(filters.dateFrom + 'T00:00:00.000Z') : new Date('1970-01-01T00:00:00.000Z')} AND ds."registeredDate" <= ${filters.dateTo ? new Date(filters.dateTo + 'T23:59:59.999Z') : new Date('2999-12-31T23:59:59.999Z')})
        )`
        : Prisma.empty;

    const customsOfficeSql = filters.customsOffice
        ? Prisma.sql` AND ds."customsOffice" ILIKE ${'%' + filters.customsOffice + '%'}`
        : Prisma.empty;

    const currencySql = filters.currency && filters.currency !== 'all'
        ? Prisma.sql` AND (ds."currency" = ${filters.currency} OR ds."invoiceCurrency" = ${filters.currency})`
        : Prisma.empty;

    const consignorSql = filters.consignor
        ? Prisma.sql` AND ds."senderName" ILIKE ${'%' + filters.consignor + '%'}`
        : Prisma.empty;

    const consigneeSql = filters.consignee
        ? Prisma.sql` AND ds."recipientName" ILIKE ${'%' + filters.consignee + '%'}`
        : Prisma.empty;

    const contractHolderSql = filters.contractHolder
        ? Prisma.sql` AND ds."contractHolder" ILIKE ${'%' + filters.contractHolder + '%'}`
        : Prisma.empty;

    const representativeSql = filters.representative
        ? Prisma.sql` AND ds."representativeName" ILIKE ${'%' + filters.representative + '%'}`
        : Prisma.empty;

    const carrierSql = filters.carrier
        ? Prisma.sql` AND ds."carrierName" ILIKE ${'%' + filters.carrier + '%'}`
        : Prisma.empty;

    const bankSql = filters.bank
        ? Prisma.sql` AND ds."bankName" ILIKE ${'%' + filters.bank + '%'}`
        : Prisma.empty;

    const declarationTypeSql = filters.declarationType
        ? Prisma.sql` AND ds."declarationType" = ANY(${filters.declarationType.split(',').map(t => t.trim()).filter(Boolean)}::text[])`
        : Prisma.empty;

    const searchSql = filters.searchTerm
        ? Prisma.sql` AND (
            d."mrn" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
            OR d."customsId" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
            OR ds."senderName" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
            OR ds."recipientName" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
            OR ds."contractHolder" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
            OR ds."customsOffice" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
            OR ds."declarationType" ILIKE ${'%' + filters.searchTerm.trim() + '%'}
        )`
        : Prisma.empty;

    const hsCodeSql = filters.hsCode
        ? Prisma.sql` AND dh."hsCode" ILIKE ${'%' + filters.hsCode + '%'}`
        : Prisma.empty;

    // Use raw SQL for new fields to avoid coupling to Prisma Client regeneration.
    const [topRepresentatives, topCarriers, topBanks] = await Promise.all([
        db.$queryRaw<Array<{ name: string; count: bigint | number; totalValue: number | null }>>(Prisma.sql`
            SELECT
                ds."representativeName" as name,
                COUNT(*) as count,
                COALESCE(SUM(ds."customsValue"), 0) as "totalValue"
            FROM "DeclarationSummary" ds
            JOIN "Declaration" d ON d."id" = ds."declarationId"
            WHERE d."companyId" = ANY(${companyIdArray}::text[]) ${fixtureSql}
            AND ${archiveVisibleSql(Prisma.sql`d."mrn"`, Prisma.sql`ds."declarationType"`)}
            ${eeSql}
            ${dateSql}
            ${customsOfficeSql}
            ${currencySql}
            ${consignorSql}
            ${consigneeSql}
            ${representativeSql}
            ${carrierSql}
            ${bankSql}
            ${contractHolderSql}
            ${declarationTypeSql}
            ${searchSql}
            AND ds."representativeName" IS NOT NULL
            GROUP BY ds."representativeName"
            ORDER BY count DESC
            LIMIT 10;
        `),
        db.$queryRaw<Array<{ name: string; count: bigint | number; totalValue: number | null }>>(Prisma.sql`
            SELECT
                ds."carrierName" as name,
                COUNT(*) as count,
                COALESCE(SUM(ds."customsValue"), 0) as "totalValue"
            FROM "DeclarationSummary" ds
            JOIN "Declaration" d ON d."id" = ds."declarationId"
            WHERE d."companyId" = ANY(${companyIdArray}::text[]) ${fixtureSql}
            AND ${archiveVisibleSql(Prisma.sql`d."mrn"`, Prisma.sql`ds."declarationType"`)}
            ${eeSql}
            ${dateSql}
            ${customsOfficeSql}
            ${currencySql}
            ${consignorSql}
            ${consigneeSql}
            ${representativeSql}
            ${carrierSql}
            ${bankSql}
            ${contractHolderSql}
            ${declarationTypeSql}
            ${searchSql}
            AND ds."carrierName" IS NOT NULL
            GROUP BY ds."carrierName"
            ORDER BY count DESC
            LIMIT 10;
        `),
        db.$queryRaw<Array<{ name: string; count: bigint | number; totalValue: number | null }>>(Prisma.sql`
            SELECT
                ds."bankName" as name,
                COUNT(*) as count,
                COALESCE(SUM(ds."customsValue"), 0) as "totalValue"
            FROM "DeclarationSummary" ds
            JOIN "Declaration" d ON d."id" = ds."declarationId"
            WHERE d."companyId" = ANY(${companyIdArray}::text[]) ${fixtureSql}
            AND ${archiveVisibleSql(Prisma.sql`d."mrn"`, Prisma.sql`ds."declarationType"`)}
            ${eeSql}
            ${dateSql}
            ${customsOfficeSql}
            ${currencySql}
            ${consignorSql}
            ${consigneeSql}
            ${representativeSql}
            ${carrierSql}
            ${bankSql}
            ${contractHolderSql}
            ${declarationTypeSql}
            ${searchSql}
            AND ds."bankName" IS NOT NULL
            GROUP BY ds."bankName"
            ORDER BY count DESC
            LIMIT 10;
        `),
    ]);

    const topHSCodes = await db.$queryRaw<
        Array<{ code: string; count: bigint | number; totalvalue: number | null }>
    >(Prisma.sql`
        SELECT
            dh."hsCode" as code,
            COUNT(*) as count,
            COALESCE(SUM(ds."customsValue"), 0) as totalValue
        FROM "DeclarationHsCode" dh
        JOIN "Declaration" d ON d."id" = dh."declarationId"
        LEFT JOIN "DeclarationSummary" ds ON ds."declarationId" = d."id"
        WHERE d."companyId" = ANY(${companyIdArray}::text[]) ${fixtureSql}
        AND ${archiveVisibleSql(Prisma.sql`d."mrn"`, Prisma.sql`ds."declarationType"`)}
            ${eeSql}
        ${dateSql}
        ${customsOfficeSql}
        ${currencySql}
        ${consignorSql}
        ${consigneeSql}
        ${representativeSql}
        ${carrierSql}
        ${bankSql}
        ${contractHolderSql}
        ${declarationTypeSql}
        ${searchSql}
        ${hsCodeSql}
        GROUP BY dh."hsCode"
        ORDER BY count DESC
        LIMIT 10;
    `);

    const stats = {
        total: totals._count?._all ?? 0,
        byStatus,
        totalCustomsValue: totals._sum?.customsValue ?? 0,
        totalInvoiceValue: totals._sum?.invoiceValueUah ?? 0,
        totalItems: totals._sum?.totalItems ?? 0,
        topConsignors: (topConsignors || [])
            .filter(x => x.senderName)
            .map((x: any) => ({
                name: x.senderName,
                count: x._count?.senderName ?? 0,
                totalValue: x._sum?.customsValue ?? 0,
            })),
        topConsignees: (topConsignees || [])
            .filter(x => x.recipientName)
            .map((x: any) => ({
                name: x.recipientName,
                count: x._count?.recipientName ?? 0,
                totalValue: x._sum?.customsValue ?? 0,
            })),
        topRepresentatives: (topRepresentatives || []).map((x: any) => ({
            name: x.name,
            count: Number(x.count),
            totalValue: Number(x.totalValue ?? 0),
        })),
        topCarriers: (topCarriers || []).map((x: any) => ({
            name: x.name,
            count: Number(x.count),
            totalValue: Number(x.totalValue ?? 0),
        })),
        topBanks: (topBanks || []).map((x: any) => ({
            name: x.name,
            count: Number(x.count),
            totalValue: Number(x.totalValue ?? 0),
        })),
        topContractHolders: (topContractHolders || [])
            .filter(x => x.contractHolder)
            .map((x: any) => ({
                name: x.contractHolder,
                count: x._count?.contractHolder ?? 0,
                totalValue: x._sum?.customsValue ?? 0,
            })),
        topHSCodes: (topHSCodes || []).map((x: any) => ({
            code: x.code,
            count: Number(x.count),
            totalValue: Number(x.totalvalue ?? x.totalValue ?? 0),
        })),
        topDeclarationTypes: (topDeclarationTypes || [])
            .filter(x => x.declarationType)
            .map((x: any) => ({
                type: x.declarationType,
                count: x._count?.declarationType ?? 0,
                totalValue: x._sum?.customsValue ?? 0,
            })),
        topCustomsOffices: (topCustomsOffices || [])
            .filter(x => x.customsOffice)
            .map((x: any) => ({
                office: x.customsOffice,
                count: x._count?.customsOffice ?? 0,
                totalValue: x._sum?.customsValue ?? 0,
            })),
    };

    setCachedArchiveStatistics(cacheKey, stats);

    return stats;
}

export async function getArchiveAutocompleteSuggestions(
    field:
        | 'customsOffice'
        | 'consignor'
        | 'consignee'
        | 'representative'
        | 'carrier'
        | 'bank'
        | 'contractHolder'
        | 'hsCode'
        | 'declarationType',
    query: string,
    filters: {
        dateFrom?: string;
        dateTo?: string;
        customsOffice?: string;
        currency?: string;
        consignor?: string;
        consignee?: string;
        representative?: string;
        carrier?: string;
        bank?: string;
        contractHolder?: string;
        hsCode?: string;
        declarationType?: string;
        searchTerm?: string;
    } = {},
    companyIds?: string[],
    limit: number = 10,
    allowInitialOptions: boolean = false
): Promise<string[]> {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return [];
    }

    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed && allowInitialOptions !== true) {
        return [];
    }

    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 20) : 10;

    const { getActiveCompanyWithAccess, filterAllowedCompanyIds } = await import("@/lib/company-access");
    const access = await getActiveCompanyWithAccess();

    if (!access.success || !access.companyId) {
        return [];
    }

    const showEeDeclarations = await getShowEeDeclarationsForCompany(access.companyId);

    let targetCompanyIds: string[];
    if (companyIds && companyIds.length > 0) {
        const allowedIds = await filterAllowedCompanyIds(companyIds);
        if (allowedIds.length === 0) {
            return [];
        }
        targetCompanyIds = allowedIds;
    } else {
        targetCompanyIds = [access.companyId];
    }

    const baseDeclarationWhere: any = {
        companyId: targetCompanyIds.length === 1 ? targetCompanyIds[0] : { in: targetCompanyIds },
    };

    const summaryWhere: any = { declaration: { ...baseDeclarationWhere, ...archiveVisibleDeclaration } };

    if (!showEeDeclarations) {
        summaryWhere.NOT = { declarationType: { endsWith: 'ЕЕ' } };
    }

    if (field !== 'customsOffice' && filters.customsOffice) {
        summaryWhere.customsOffice = { contains: filters.customsOffice, mode: 'insensitive' as const };
    }

    if (filters.currency && filters.currency !== 'all') {
        summaryWhere.AND = [{ OR: [
            { currency: filters.currency },
            { invoiceCurrency: filters.currency },
        ] }];
    }

    if (field !== 'consignor' && filters.consignor) {
        summaryWhere.senderName = { contains: filters.consignor, mode: 'insensitive' as const };
    }

    if (field !== 'consignee' && filters.consignee) {
        summaryWhere.recipientName = { contains: filters.consignee, mode: 'insensitive' as const };
    }

    if (field !== 'representative' && filters.representative) {
        summaryWhere.representativeName = { contains: filters.representative, mode: 'insensitive' as const };
    }

    if (field !== 'carrier' && filters.carrier) {
        summaryWhere.carrierName = { contains: filters.carrier, mode: 'insensitive' as const };
    }

    if (field !== 'bank' && filters.bank) {
        summaryWhere.bankName = { contains: filters.bank, mode: 'insensitive' as const };
    }

    if (field !== 'contractHolder' && filters.contractHolder) {
        summaryWhere.contractHolder = { contains: filters.contractHolder, mode: 'insensitive' as const };
    }

    if (field !== 'declarationType' && filters.declarationType) {
        const types = filters.declarationType.split(',').map(t => t.trim()).filter(Boolean);
        if (types.length > 0) {
            summaryWhere.declarationType = { in: types };
        }
    }

    const fixedCalendar = Boolean((filters.dateFrom || filters.dateTo) && await isReportDatesFiltersPilot(targetCompanyIds));
    if (filters.dateFrom || filters.dateTo) {
        const dateFilter: any = {};
        const summaryDateFilter: any = {};

        if (filters.dateFrom) {
            const fromDate = getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
            dateFilter.gte = fromDate;
            summaryDateFilter.gte = fromDate;
        }

        if (filters.dateTo) {
            const toDate = getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
            dateFilter.lte = toDate;
            summaryDateFilter.lte = toDate;
        }

        summaryWhere.OR = [
            { declaration: { date: dateFilter } },
            { registeredDate: summaryDateFilter },
        ];
    }

    if (filters.searchTerm) {
        const searchTerm = filters.searchTerm.trim();
        const existingAnd = Array.isArray(summaryWhere.AND) ? summaryWhere.AND : [];
        summaryWhere.AND = [
            ...existingAnd,
            {
                OR: [
                    { declaration: { mrn: { contains: searchTerm, mode: 'insensitive' as const } } },
                    { declaration: { customsId: { contains: searchTerm, mode: 'insensitive' as const } } },
                    { senderName: { contains: searchTerm, mode: 'insensitive' as const } },
                    { recipientName: { contains: searchTerm, mode: 'insensitive' as const } },
                    { contractHolder: { contains: searchTerm, mode: 'insensitive' as const } },
                    { customsOffice: { contains: searchTerm, mode: 'insensitive' as const } },
                    { declarationType: { contains: searchTerm, mode: 'insensitive' as const } },
                ]
            }
        ];
    }

    if (field !== 'hsCode' && filters.hsCode) {
        summaryWhere.declaration.hsCodes = {
            some: {
                hsCode: {
                    contains: filters.hsCode,
                    mode: 'insensitive' as const,
                }
            }
        };
    }

    if (field === 'hsCode') {
        const declAnd: any[] = [archiveVisibleDeclaration];

        if (!showEeDeclarations) {
            declAnd.push({ NOT: { summary: { declarationType: { endsWith: 'ЕЕ' } } } });
        }

        if (filters.dateFrom || filters.dateTo) {
            const dateFilter: any = {};
            const summaryDateFilter: any = {};

            if (filters.dateFrom) {
                const fromDate = getArchiveDayBound(filters.dateFrom, 'start', fixedCalendar);
                dateFilter.gte = fromDate;
                summaryDateFilter.gte = fromDate;
            }
            if (filters.dateTo) {
                const toDate = getArchiveDayBound(filters.dateTo, 'end', fixedCalendar);
                dateFilter.lte = toDate;
                summaryDateFilter.lte = toDate;
            }

            declAnd.push({
                OR: [
                    { date: dateFilter },
                    { summary: { registeredDate: summaryDateFilter } },
                ]
            });
        }

        if (filters.customsOffice) {
            declAnd.push({ summary: { customsOffice: { contains: filters.customsOffice, mode: 'insensitive' as const } } });
        }

        if (filters.currency && filters.currency !== 'all') {
            declAnd.push({
                OR: [
                    { summary: { currency: filters.currency } },
                    { summary: { invoiceCurrency: filters.currency } },
                ]
            });
        }

        if (filters.consignor) {
            declAnd.push({ summary: { senderName: { contains: filters.consignor, mode: 'insensitive' as const } } });
        }

        if (filters.consignee) {
            declAnd.push({ summary: { recipientName: { contains: filters.consignee, mode: 'insensitive' as const } } });
        }

        const parties = getArchivePartySummaryFilters(filters);
        if (Object.keys(parties).length > 0) declAnd.push({ summary: parties });

        if (filters.contractHolder) {
            declAnd.push({ summary: { contractHolder: { contains: filters.contractHolder, mode: 'insensitive' as const } } });
        }

        if (filters.declarationType) {
            const types = filters.declarationType.split(',').map(t => t.trim()).filter(Boolean);
            if (types.length > 0) {
                declAnd.push({ summary: { declarationType: { in: types } } });
            }
        }

        if (filters.searchTerm) {
            const s = filters.searchTerm.trim();
            declAnd.push({
                OR: [
                    { mrn: { contains: s, mode: 'insensitive' as const } },
                    { customsId: { contains: s, mode: 'insensitive' as const } },
                    { summary: { senderName: { contains: s, mode: 'insensitive' as const } } },
                    { summary: { recipientName: { contains: s, mode: 'insensitive' as const } } },
                    { summary: { contractHolder: { contains: s, mode: 'insensitive' as const } } },
                    { summary: { customsOffice: { contains: s, mode: 'insensitive' as const } } },
                    { summary: { declarationType: { contains: s, mode: 'insensitive' as const } } },
                ]
            });
        }

        const hs = await db.declarationHsCode.groupBy({
            by: ['hsCode'],
            where: {
                hsCode: trimmed ? { contains: trimmed, mode: 'insensitive' } : { not: '' },
                declaration: { AND: [baseDeclarationWhere, ...declAnd] },
            },
            take: safeLimit,
            orderBy: { hsCode: 'asc' },
        });

        return (hs || []).map(x => x.hsCode).filter(Boolean);
    }

    const summaryFieldMap = {
        customsOffice: 'customsOffice',
        consignor: 'senderName',
        consignee: 'recipientName',
        representative: 'representativeName',
        carrier: 'carrierName',
        bank: 'bankName',
        contractHolder: 'contractHolder',
        declarationType: 'declarationType',
    } as const;

    if (!Object.hasOwn(summaryFieldMap, field)) return [];
    const summaryField = summaryFieldMap[field];
    const rows = await db.declarationSummary.groupBy({
        by: [summaryField],
        where: {
            AND: [
                summaryWhere,
                { [summaryField]: { not: null } },
                { [summaryField]: trimmed ? { contains: trimmed, mode: 'insensitive' } : { not: '' } },
            ],
        },
        take: safeLimit,
        orderBy: { [summaryField]: 'asc' } as Record<typeof summaryField, 'asc'>,
    });

    return rows.map(row => row[summaryField]).filter((value): value is string => !!value);
}

// Helper function to decode windows-1251 text that was incorrectly saved
// When win1251 bytes are saved as JSON, each byte becomes a char with that code
// Example: "ІМ ЕЕ" (win1251: 0xC7 0xCC 0x20 0xC5 0xC5) becomes chars with codes 199, 204, 32, 197, 197
// We need to treat each char code as a win1251 byte and decode it
export async function decodeWindows1251Text(text: string | null | undefined): Promise<string> {
    if (!text) return '---';

    // Check if already correctly encoded
    if (/^[А-ЯЁа-яёІіЇїЄєҐґ\s\d]+$/.test(text)) {
        return text;
    }

    try {
        // Convert string to buffer treating each char code as a byte
        // This handles the case where win1251 bytes are stored as single-byte chars
        const bytes = Buffer.alloc(text.length);
        for (let i = 0; i < text.length; i++) {
            const charCode = text.charCodeAt(i);
            // Treat char code as win1251 byte (0-255)
            // If char code is > 255, it's multi-byte UTF-8, but we want the byte value
            bytes[i] = charCode > 255 ? (charCode & 0xFF) : charCode;
        }

        // Decode as windows-1251 using iconv
        const decoded = iconv.decode(bytes, 'win1251');
        return decoded;
    } catch (error) {
        console.error("Decode error:", error, "for text:", text);
        return text;
    }
}

export async function deleteDeclaration(id: string) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    let companyScopeKey: string | null = null;
    let userScopeKey: string | null = null;

    try {
        const { requireActiveCompanyAccess } = await import("@/lib/company-access");
        const access = await requireActiveCompanyAccess(['OWNER', 'MEMBER']);

        if (!access.success || !access.companyId) {
            return { error: access.error || "Активна компанія не встановлена" };
        }

        const userId = session.user.id
            ? session.user.id
            : (await db.user.findUnique({ where: { email: session.user.email }, select: { id: true } }))?.id;

        if (!userId) {
            return { error: "Неавторизований доступ" };
        }

        const { acquireOperationLock, releaseOperationLock, startOperationLog, finishOperationLog } = await import("@/lib/operations");

        companyScopeKey = `delete_declarations_company_${access.companyId}`;
        userScopeKey = `delete_declarations_user_${userId}`;
        const ttlMs = 5 * 60 * 1000;

        const lock1 = await acquireOperationLock({
            scopeKey: companyScopeKey,
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            ttlMs,
        });

        if (!lock1.ok) {
            const op = await startOperationLog({
                operation: 'DELETE_DECLARATIONS',
                companyId: access.companyId,
                userId,
                meta: { kind: 'single', id },
            });
            await finishOperationLog({
                id: op.id,
                status: 'blocked',
                details: 'Delete already running (company lock)',
            });
            return { error: "Операція видалення вже виконується. Спробуйте пізніше." };
        }

        const lock2 = await acquireOperationLock({
            scopeKey: userScopeKey,
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            ttlMs,
        });

        if (!lock2.ok) {
            await releaseOperationLock(companyScopeKey);
            const op = await startOperationLog({
                operation: 'DELETE_DECLARATIONS',
                companyId: access.companyId,
                userId,
                meta: { kind: 'single', id },
            });
            await finishOperationLog({
                id: op.id,
                status: 'blocked',
                details: 'Delete already running (user lock)',
            });
            return { error: "Операція видалення вже виконується. Спробуйте пізніше." };
        }

        const op = await startOperationLog({
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            meta: { kind: 'single', id },
        });

        const { deleteDeclarationsAndRemember } = await import("@/lib/deleted-declarations");
        const result = await deleteDeclarationsAndRemember(access.companyId, userId, { id, ...archiveVisibleDeclaration }, 1);
        if (result.aliasBlocked) return { error: (await import('@/lib/local-alias-mutation-guard')).aliasMutationBlocked };
        if (!result.found) {
            await finishOperationLog({
                id: op.id,
                status: 'error',
                details: 'Declaration not found or no access',
            });
            return { error: "Декларацію не знайдено або немає доступу" };
        }

        await finishOperationLog({
            id: op.id,
            status: 'success',
            meta: { deletedCount: 1 },
        });

        try {
            const { invalidateCompanyStatisticsCache, clearAllStatisticsCache } = await import("@/lib/statistics-cache");
            invalidateCompanyStatisticsCache(access.companyId);
            clearAllStatisticsCache();
        } catch {
            // ignore
        }

        revalidatePath("/dashboard/archive");
        revalidatePath("/dashboard");
        revalidatePath("/dashboard/sync");
        return { success: true };
    } catch (error: any) {
        console.error("Delete declaration error:", error);
        return { error: "Помилка видалення: " + error.message };
    } finally {
        try {
            if (userScopeKey || companyScopeKey) {
                const { releaseOperationLock } = await import("@/lib/operations");
                if (userScopeKey) await releaseOperationLock(userScopeKey);
                if (companyScopeKey) await releaseOperationLock(companyScopeKey);
            }
        } catch {
            // ignore
        }
    }
}

/**
 * Get loading status for periods (for status bar visualization)
 * Checks which periods have declarations loaded (60.1 only vs full 60.1+61.1)
 * 
 * @param periodDays - Number of days per period (default: 7 for weekly periods)
 * @returns Array of period status objects
 */
export async function getPeriodsLoadingStatus(periodDays: number = 7) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    try {
        const { getActiveCompanyWithAccess } = await import("@/lib/company-access");
        const access = await getActiveCompanyWithAccess();

        if (!access.success || !access.companyId) {
            return { error: "Активна компанія не встановлена" };
        }

        // Calculate date range: current year + 3 previous full years (from Jan 1) to today
        const now = new Date();
        const dateTo = new Date(now);
        dateTo.setHours(23, 59, 59, 999);

        const dateFrom = new Date(now.getFullYear() - 3, 0, 1);
        dateFrom.setHours(0, 0, 0, 0);

        // Split into periods
        const periods: Array<{ start: Date; end: Date }> = [];
        let currentStart = new Date(dateFrom);

        while (currentStart < dateTo) {
            const currentEnd = new Date(currentStart);
            currentEnd.setDate(currentEnd.getDate() + periodDays - 1);
            currentEnd.setHours(23, 59, 59, 999);

            if (currentEnd > dateTo) {
                currentEnd.setTime(dateTo.getTime());
            }

            periods.push({
                start: new Date(currentStart),
                end: new Date(currentEnd)
            });

            currentStart = new Date(currentEnd);
            currentStart.setDate(currentStart.getDate() + 1);
            currentStart.setHours(0, 0, 0, 0);
        }

        // Efficient: single DB query grouped by period index.
        // We treat "full" as having a DeclarationSummary row (61.1 parsed).
        // This avoids loading xmlData and avoids hundreds of parallel queries.

        const rows = await db.$queryRaw<
            Array<{ idx: number; count: bigint | number; fulldatacount: bigint | number }>
        >(Prisma.sql`
            SELECT
                FLOOR(EXTRACT(EPOCH FROM (d."date" - ${dateFrom})) / 86400 / ${periodDays})::int AS idx,
                COUNT(*) AS count,
                SUM(CASE WHEN ds."id" IS NOT NULL THEN 1 ELSE 0 END) AS fullDataCount
            FROM "Declaration" d
            LEFT JOIN "DeclarationSummary" ds ON ds."declarationId" = d."id"
            WHERE d."companyId" = ${access.companyId}
              AND d."date" >= ${dateFrom}
              AND d."date" <= ${dateTo}
            GROUP BY idx
            ORDER BY idx;
        `);

        const byIdx = new Map<number, { count: number; fullDataCount: number }>();
        for (const r of rows) {
            byIdx.set(Number(r.idx), {
                count: Number(r.count),
                fullDataCount: Number((r as any).fulldatacount ?? (r as any).fullDataCount ?? 0),
            });
        }

        const periodsStatus = periods.map((period, idx) => {
            const data = byIdx.get(idx) || { count: 0, fullDataCount: 0 };

            if (data.count === 0) {
                return {
                    start: period.start,
                    end: period.end,
                    status: 'empty' as const,
                    count: 0,
                    fullDataCount: 0
                };
            }

            return {
                start: period.start,
                end: period.end,
                status: data.fullDataCount === data.count ? 'full' as const :
                    data.fullDataCount > 0 ? 'partial' as const : 'list_only' as const,
                count: data.count,
                fullDataCount: data.fullDataCount
            };
        });

        return {
            success: true,
            periods: periodsStatus,
            periodDays: periodDays,
            totalPeriods: periodsStatus.length
        };
    } catch (error: any) {
        console.error("Error getting periods loading status:", error);
        return { error: error.message || "Помилка отримання статусу періодів" };
    }
}

export async function deleteDeclarationsByPeriod(dateFrom: Date, dateTo: Date, companyId: string) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    let companyScopeKey: string | null = null;
    let userScopeKey: string | null = null;
    let ownsCompanyLock = false;
    let ownsUserLock = false;

    try {
        if (typeof companyId !== 'string' || !companyId.trim()) {
            return { error: "Оберіть одну компанію для видалення за період." };
        }
        if (!(dateFrom instanceof Date) || !(dateTo instanceof Date)
            || !Number.isFinite(dateFrom.getTime()) || !Number.isFinite(dateTo.getTime()) || dateFrom > dateTo) {
            return { error: "Вкажіть коректний період." };
        }
        const { checkCompanyAccess } = await import("@/lib/company-access");
        const access = await checkCompanyAccess(companyId);

        if (!access.success || !access.companyId || (access.role !== 'OWNER' && access.role !== 'MEMBER')) {
            return { error: "Недостатньо прав для видалення в цій компанії." };
        }

        const userId = session.user.id
            ? session.user.id
            : (await db.user.findUnique({ where: { email: session.user.email }, select: { id: true } }))?.id;

        if (!userId) {
            return { error: "Неавторизований доступ" };
        }

        const { acquireOperationLock, releaseOperationLock, startOperationLog, finishOperationLog } = await import("@/lib/operations");

        companyScopeKey = `delete_declarations_company_${access.companyId}`;
        userScopeKey = `delete_declarations_user_${userId}`;
        const ttlMs = 10 * 60 * 1000;

        const lock1 = await acquireOperationLock({
            scopeKey: companyScopeKey,
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            ttlMs,
        });

        if (!lock1.ok) {
            const blocked = await startOperationLog({
                operation: 'DELETE_DECLARATIONS',
                companyId: access.companyId,
                userId,
                meta: { kind: 'period', dateFrom, dateTo },
            });
            await finishOperationLog({
                id: blocked.id,
                status: 'blocked',
                details: 'Delete already running (company lock)',
            });
            return { error: "Операція видалення вже виконується. Спробуйте пізніше." };
        }

        ownsCompanyLock = true;
        const lock2 = await acquireOperationLock({
            scopeKey: userScopeKey,
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            ttlMs,
        });

        if (!lock2.ok) {
            const blocked = await startOperationLog({
                operation: 'DELETE_DECLARATIONS',
                companyId: access.companyId,
                userId,
                meta: { kind: 'period', dateFrom, dateTo },
            });
            await finishOperationLog({
                id: blocked.id,
                status: 'blocked',
                details: 'Delete already running (user lock)',
            });
            return { error: "Операція видалення вже виконується. Спробуйте пізніше." };
        }

        ownsUserLock = true;
        const op = await startOperationLog({
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            meta: { kind: 'period', dateFrom, dateTo },
        });

        // Ensure dateFrom starts at 00:00:00
        const startOfDay = new Date(dateFrom);
        startOfDay.setHours(0, 0, 0, 0);

        // Ensure dateTo ends at 23:59:59
        const endOfDay = new Date(dateTo);
        endOfDay.setHours(23, 59, 59, 999);

        const { deleteDeclarationsAndRemember } = await import("@/lib/deleted-declarations");
        const result = await deleteDeclarationsAndRemember(access.companyId, userId, {
            ...archiveVisibleDeclaration,
            date: { gte: startOfDay, lte: endOfDay },
        });
        if (result.aliasBlocked) {
            await finishOperationLog({ id: op.id, status: 'blocked', details: 'Linked declaration group' });
            return { error: (await import('@/lib/local-alias-mutation-guard')).aliasMutationBlocked };
        }
        if (!result.found) {
            await finishOperationLog({ id: op.id, status: 'blocked', details: 'Company access no longer permits deletion' });
            return { error: "Недостатньо прав для видалення." };
        }

        await finishOperationLog({
            id: op.id,
            status: 'success',
            meta: { deletedCount: result.count },
        });

        try {
            const { invalidateCompanyStatisticsCache, clearAllStatisticsCache } = await import("@/lib/statistics-cache");
            invalidateCompanyStatisticsCache(access.companyId);
            clearAllStatisticsCache();
        } catch {
            // ignore
        }

        revalidatePath("/dashboard/archive");
        revalidatePath("/dashboard");
        revalidatePath("/dashboard/sync");
        return { success: true, count: result.count };
    } catch (error: any) {
        console.error("Delete declarations by period error:", error);
        return { error: "Помилка видалення: " + error.message };
    } finally {
        try {
            if (userScopeKey || companyScopeKey) {
                const { releaseOperationLock } = await import("@/lib/operations");
                if (ownsUserLock && userScopeKey) await releaseOperationLock(userScopeKey);
                if (ownsCompanyLock && companyScopeKey) await releaseOperationLock(companyScopeKey);
            }
        } catch {
            // ignore
        }
    }
}

export async function deleteDeclarationsByIds(ids: string[]) {
    const session = await auth();

    if (!session || !session.user || !session.user.email) {
        return { error: "Неавторизований доступ" };
    }

    if (!ids || ids.length === 0) {
        return { error: "Не вибрано декларацій для видалення" };
    }

    let companyScopeKey: string | null = null;
    let userScopeKey: string | null = null;

    try {
        const { requireActiveCompanyAccess } = await import("@/lib/company-access");
        const access = await requireActiveCompanyAccess(['OWNER', 'MEMBER']);

        if (!access.success || !access.companyId) {
            return { error: access.error || "Активна компанія не встановлена" };
        }

        const userId = session.user.id
            ? session.user.id
            : (await db.user.findUnique({ where: { email: session.user.email }, select: { id: true } }))?.id;

        if (!userId) {
            return { error: "Неавторизований доступ" };
        }

        const { acquireOperationLock, releaseOperationLock, startOperationLog, finishOperationLog } = await import("@/lib/operations");

        companyScopeKey = `delete_declarations_company_${access.companyId}`;
        userScopeKey = `delete_declarations_user_${userId}`;
        const ttlMs = 10 * 60 * 1000;

        const lock1 = await acquireOperationLock({
            scopeKey: companyScopeKey,
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            ttlMs,
        });

        if (!lock1.ok) {
            const blocked = await startOperationLog({
                operation: 'DELETE_DECLARATIONS',
                companyId: access.companyId,
                userId,
                meta: { kind: 'ids', idsCount: ids.length },
            });
            await finishOperationLog({
                id: blocked.id,
                status: 'blocked',
                details: 'Delete already running (company lock)',
            });
            return { error: "Операція видалення вже виконується. Спробуйте пізніше." };
        }

        const lock2 = await acquireOperationLock({
            scopeKey: userScopeKey,
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            ttlMs,
        });

        if (!lock2.ok) {
            await releaseOperationLock(companyScopeKey);
            const blocked = await startOperationLog({
                operation: 'DELETE_DECLARATIONS',
                companyId: access.companyId,
                userId,
                meta: { kind: 'ids', idsCount: ids.length },
            });
            await finishOperationLog({
                id: blocked.id,
                status: 'blocked',
                details: 'Delete already running (user lock)',
            });
            return { error: "Операція видалення вже виконується. Спробуйте пізніше." };
        }

        const op = await startOperationLog({
            operation: 'DELETE_DECLARATIONS',
            companyId: access.companyId,
            userId,
            meta: { kind: 'ids', idsCount: ids.length },
        });

        const selectedIds = [...new Set(ids)];
        const { deleteDeclarationsAndRemember } = await import("@/lib/deleted-declarations");
        const result = await deleteDeclarationsAndRemember(access.companyId, userId, {
            ...archiveVisibleDeclaration,
            id: { in: selectedIds },
        }, selectedIds.length);
        if (result.aliasBlocked) {
            await finishOperationLog({ id: op.id, status: 'blocked', details: 'Linked declaration group' });
            return { error: (await import('@/lib/local-alias-mutation-guard')).aliasMutationBlocked };
        }
        if (!result.found) {
            await finishOperationLog({
                id: op.id,
                status: 'error',
                details: 'Some declarations not found or no access',
                meta: { idsCount: selectedIds.length },
            });
            return { error: "Деякі декларації не знайдено або немає доступу" };
        }

        await finishOperationLog({
            id: op.id,
            status: 'success',
            meta: { deletedCount: result.count },
        });

        try {
            const { invalidateCompanyStatisticsCache, clearAllStatisticsCache } = await import("@/lib/statistics-cache");
            invalidateCompanyStatisticsCache(access.companyId);
            clearAllStatisticsCache();
        } catch {
            // ignore
        }

        revalidatePath("/dashboard/archive");
        revalidatePath("/dashboard");
        revalidatePath("/dashboard/sync");
        return { success: true, count: result.count };
    } catch (error: any) {
        console.error("Delete declarations by IDs error:", error);
        return { error: "Помилка видалення: " + error.message };
    } finally {
        try {
            if (userScopeKey || companyScopeKey) {
                const { releaseOperationLock } = await import("@/lib/operations");
                if (userScopeKey) await releaseOperationLock(userScopeKey);
                if (companyScopeKey) await releaseOperationLock(companyScopeKey);
            }
        } catch {
            // ignore
        }
    }
}
