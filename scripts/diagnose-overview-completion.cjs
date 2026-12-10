const { parseArgs } = require('node:util');
const { Prisma, PrismaClient } = require('@prisma/client');
const { classify } = require('./lib/overview-completion-diagnostic.cjs');
require('dotenv/config');

const MAX_BYTES = 768 * 1024;
const add = (map, key, n = 1) => { map[key] = (map[key] ?? 0) + n; };
const group = () => ({ rows:0, alreadyFilled:0, sampled:0, oversized:0, productionResult:{}, missingStoredShapes:{},
    missingSignals:{}, missingExactClockShapes:{} });
const channels = { 'ee-hidden-in-own-overview':group(), 'ee-visible-in-own-overview':group(), 'non-ee':group(), 'unknown-summary-type':group() };
const bucket = (type, showEe) => type === 'ee' ? (showEe ? 'ee-visible-in-own-overview' : 'ee-hidden-in-own-overview') : type;
const cohort = Prisma.sql`CASE WHEN right(trim(coalesce(s."declarationType", '')), 2) = 'ЕЕ' THEN 'ee'
    WHEN nullif(trim(s."declarationType"), '') IS NULL THEN 'unknown-summary-type' ELSE 'non-ee' END`;

async function main() {
    const { values } = parseArgs({ options: {
        'max-companies': { type:'string', default:'12' },
        'per-cohort': { type:'string', default:'12' },
    } });
    const companyCap = Number(values['max-companies']), perCohort = Number(values['per-cohort']);
    if (!Number.isInteger(companyCap) || companyCap < 1 || companyCap > 20 ||
        !Number.isInteger(perCohort) || perCohort < 1 || perCohort > 25) throw new Error('Invalid sample bounds');
    const { inspectStoredCompletion } = require(process.env.MRNODE_COMPLETION_PARSER);
    if (typeof inspectStoredCompletion !== 'function') throw new Error('Missing installed production parser');
    const db = new PrismaClient();
    const read = query => db.$transaction(async tx => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`;
        return query(tx);
    }, { timeout: 14_000 });

    try {
        const companies = await read(tx => tx.$queryRaw(Prisma.sql`
            SELECT c.id, coalesce(c."syncSettings"->'showEeDeclarations' = 'true'::jsonb, false) AS "showEe"
            FROM "Company" c WHERE c."isActive" AND c."deletedAt" IS NULL
            AND EXISTS (SELECT 1 FROM "UserCompany" uc WHERE uc."companyId" = c.id AND uc."isActive")
            ORDER BY c.id LIMIT ${companyCap + 1}
        `));
        for (const company of companies.slice(0, companyCap)) {
            const { counts, sample } = await read(async tx => {
                const counts = await tx.$queryRaw(Prisma.sql`
                    SELECT ${cohort} AS cohort, count(*) AS total, count(s."customsCompletedAt") AS filled
                    FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d.id
                    WHERE d."companyId" = ${company.id} AND d.status = 'CLEARED' GROUP BY 1
                `);
                const sample = await tx.$queryRaw(Prisma.sql`
                    SELECT g.name AS cohort, pick.payload, pick.oversized
                    FROM (VALUES ('ee'), ('non-ee'), ('unknown-summary-type')) g(name)
                    CROSS JOIN LATERAL (
                        SELECT CASE WHEN octet_length(d."xmlData") <= ${MAX_BYTES} THEN d."xmlData" END AS payload,
                            coalesce(octet_length(d."xmlData") > ${MAX_BYTES},false) AS oversized
                        FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d.id
                        WHERE d."companyId" = ${company.id} AND d.status = 'CLEARED' AND s."customsCompletedAt" IS NULL
                            AND ${cohort} = g.name
                        ORDER BY d.id LIMIT ${perCohort}
                    ) pick
                `);
                return { counts, sample };
            });
            for (const row of counts) {
                const out = channels[bucket(row.cohort, company.showEe)];
                out.rows += Number(row.total);
                out.alreadyFilled += Number(row.filled);
            }
            for (const row of sample) {
                const out = channels[bucket(row.cohort, company.showEe)];
                out.sampled++;
                if (row.oversized) { out.oversized++; continue; }
                const result = classify(row.payload, inspectStoredCompletion);
                add(out.productionResult, result.reference);
                if (result.reference === 'confirmed') continue; // Control; never mix with missing evidence.
                add(out.missingStoredShapes, result.shape);
                for (const signal of result.signals) add(out.missingSignals, signal);
                for (const [clock, n] of Object.entries(result.exactClockShapes)) add(out.missingExactClockShapes, clock, n);
            }
        }
        console.log(JSON.stringify({ companiesSampled:Math.min(companies.length,companyCap),
            companyScopeTruncated:companies.length > companyCap, perCohort,
            statsAreRawRowsNotDeduplicated:true, signalsMayOverlap:true, groups:channels }));
    } finally { await db.$disconnect(); }
}
main().catch(error => { console.error('Completion diagnostic stopped:', error.code || error.name); process.exitCode = 1; });
