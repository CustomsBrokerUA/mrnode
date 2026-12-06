import type { Prisma } from '@prisma/client';

const fields = {
    representative: 'representativeName',
    carrier: 'carrierName',
    bank: 'bankName',
} as const;

const filterKeys = Object.keys(fields) as (keyof typeof fields)[];

type PartyFilters = Partial<Record<keyof typeof fields, string>>;
type SummaryFields = Pick<Prisma.DeclarationSummaryWhereInput, (typeof fields)[keyof typeof fields]>;

export function getArchivePartySummaryFilters(filters: PartyFilters): SummaryFields {
    const summary: SummaryFields = {};
    for (const key of filterKeys) {
        const value = filters[key];
        if (value) summary[fields[key]] = { contains: value, mode: 'insensitive' };
    }
    return summary;
}

export function setArchivePartyQueryParams(params: URLSearchParams, filters: PartyFilters): void {
    for (const key of filterKeys) {
        const value = filters[key];
        if (value) params.set(key, value);
    }
}

export function readArchivePartyQueryParams(params: URLSearchParams): PartyFilters {
    const filters: PartyFilters = {};
    for (const key of filterKeys) {
        const value = params.get(key);
        if (value) filters[key] = value;
    }
    return filters;
}
