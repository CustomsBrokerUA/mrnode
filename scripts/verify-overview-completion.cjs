const { parseArgs } = require('node:util');
const { Prisma, PrismaClient } = require('@prisma/client');
require('dotenv/config');

const keys = [
    'cleared', 'filled', 'noSummaryNoPayload', 'noSummaryWithPayload', 'summaryNoPayload', 'summaryPayloadUnfilled',
];
const newTotals = () => Object.fromEntries(keys.map(key => [key, 0]));

async function main() {
    const { values } = parseArgs({ options: {
        'company-id': { type: 'string' }, 'after': { type: 'string', default: '' },
        'size': { type: 'string', default: '8' }, 'batches': { type: 'string', default: '1' },
    } });
    const size = Number(values.size), batches = Number(values.batches);
    if ((values['company-id'] && (values.after || values['company-id'].length > 128)) || values.after.length > 128 ||
        !Number.isInteger(size) || size < 1 || size > 20 || !Number.isInteger(batches) || batches < 1 || batches > 10) {
        throw new Error('Invalid company, cursor or batch bounds.');
    }
    const db = new PrismaClient();
    let after = values.after, done = false;
    const result = {
        companies: 0, companiesWithCleared: 0, companiesWithoutFilled: 0, companiesWithMissingSummaryAndPayload: 0,
        ...newTotals(), earliestFilledDay: null, latestFilledDay: null,
    };
    try {
        for (let batch = 0; batch < batches; batch++) {
            const page = await db.$transaction(async tx => {
                await tx.$executeRaw`SET TRANSACTION READ ONLY`;
                await tx.$executeRaw`SET LOCAL statement_timeout = '15s'`;
                const only = values['company-id'] ? Prisma.sql`AND c.id = ${values['company-id']}` : Prisma.empty;
                return tx.$queryRaw(Prisma.sql`
                    WITH eligible AS MATERIALIZED (
                        SELECT c.id FROM "Company" c
                        WHERE c.id > ${after} AND c."isActive" AND c."deletedAt" IS NULL ${only}
                            AND EXISTS (SELECT 1 FROM "UserCompany" u JOIN "User" account ON account.id = u."userId"
                                WHERE u."companyId" = c.id AND u."isActive" AND account.email <> 'test@gmail.com')
                        ORDER BY c.id LIMIT ${size}
                    )
                    SELECT c.id,
                        count(d.id) AS cleared,
                        count(s."customsCompletedAt") AS filled,
                        count(d.id) FILTER (WHERE s.id IS NULL AND (d."xmlData" IS NULL OR d."xmlData" = '')) AS "noSummaryNoPayload",
                        count(d.id) FILTER (WHERE s.id IS NULL AND d."xmlData" <> '') AS "noSummaryWithPayload",
                        count(d.id) FILTER (WHERE s.id IS NOT NULL AND s."customsCompletedAt" IS NULL
                            AND (d."xmlData" IS NULL OR d."xmlData" = '')) AS "summaryNoPayload",
                        count(d.id) FILTER (WHERE s.id IS NOT NULL AND s."customsCompletedAt" IS NULL AND d."xmlData" <> '') AS "summaryPayloadUnfilled",
                        to_char(min(s."customsCompletedAt")::date, 'YYYY-MM-DD') AS "earliestFilledDay",
                        to_char(max(s."customsCompletedAt")::date, 'YYYY-MM-DD') AS "latestFilledDay"
                    FROM eligible c LEFT JOIN "Declaration" d ON d."companyId" = c.id AND d.status = 'CLEARED'
                    LEFT JOIN "DeclarationSummary" s ON s."declarationId" = d.id
                    GROUP BY c.id ORDER BY c.id
                `);
            }, { timeout: 20_000 });
            for (const row of page) {
                after = row.id;
                result.companies++;
                if (row.cleared > 0n) result.companiesWithCleared++;
                if (row.cleared > 0n && row.filled === 0n) result.companiesWithoutFilled++;
                if (row.noSummaryWithPayload > 0n) result.companiesWithMissingSummaryAndPayload++;
                for (const key of keys) result[key] += Number(row[key]);
                if (row.earliestFilledDay && (!result.earliestFilledDay || row.earliestFilledDay < result.earliestFilledDay)) {
                    result.earliestFilledDay = row.earliestFilledDay;
                }
                if (row.latestFilledDay && (!result.latestFilledDay || row.latestFilledDay > result.latestFilledDay)) {
                    result.latestFilledDay = row.latestFilledDay;
                }
            }
            if (values['company-id'] || page.length < size) { done = true; break; }
        }
        console.log(JSON.stringify({ ...result, done, nextCompanyCursor: done ? null : after,
            missingSummaryWithPayloadAlarm: result.noSummaryWithPayload > 0 }));
    } finally { await db.$disconnect(); }
}

main().catch(error => { console.error('Completion verification stopped:', error.code || error.name); process.exitCode = 1; });
