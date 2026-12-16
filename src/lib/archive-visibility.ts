import { Prisma } from '@prisma/client';

// TS and EE are not shown in the archive or used in clearance reporting.
// Stored declarations and sync history are kept.
const typeSuffixes = ['/TS', '/ TS'];
const eeSuffixes = ['ЕЕ', 'EE', 'EЕ', 'ЕE'];
const tsNumberStarts = Array.from({ length: 100 }, (_, year) => `${String(year).padStart(2, '0')}TS`);
export const archiveVisibleDeclaration: Prisma.DeclarationWhereInput = {
    AND: [
        { OR: [{ mrn: null }, { NOT: { OR: tsNumberStarts.map(startsWith => ({ mrn: { startsWith, mode: 'insensitive' } })) } }] },
        { NOT: { summary: { is: { OR: [
            { declarationType: { equals: 'TS', mode: 'insensitive' } },
            ...[...typeSuffixes, ...eeSuffixes].map(endsWith => ({ declarationType: { endsWith, mode: 'insensitive' as const } })),
        ] } } } },
    ],
};

// Same inputs as the typed Prisma filter; this also works with LEFT JOIN summaries.
export function archiveVisibleSql(mrn: Prisma.Sql, declarationType: Prisma.Sql) {
    return Prisma.sql`NOT (
        coalesce(${mrn}, '') ~* '^[0-9]{2}TS'
        OR upper(coalesce(${declarationType}, '')) = 'TS'
        OR upper(coalesce(${declarationType}, '')) LIKE ANY(${[...typeSuffixes, ...eeSuffixes].map(suffix => '%' + suffix)}::text[])
    )`;
}
