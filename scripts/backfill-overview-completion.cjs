const { parseArgs } = require('node:util');
const { PrismaClient } = require('@prisma/client');
require('dotenv/config');

async function main() {
    const { values } = parseArgs({ options: {
        'company-id': { type: 'string' }, 'all-companies': { type: 'boolean' },
        'after': { type: 'string', default: '' }, 'size': { type: 'string', default: '25' },
        'batches': { type: 'string', default: '4' }, 'apply': { type: 'boolean' },
        'inspect-missing-summary': { type: 'boolean' },
    } });
    const size = Number(values.size), batches = Number(values.batches);
    const inspectMissing = values['inspect-missing-summary'] === true;
    if ((inspectMissing && values.apply) || Boolean(values['company-id']) === Boolean(values['all-companies']) ||
        !Number.isInteger(size) || size < 1 || size > 100 ||
        !Number.isInteger(batches) || batches < 1 || batches > 20 || values.after.length > 128) {
        throw new Error('Choose a company scope and valid bounds. Never combine --inspect-missing-summary with --apply.');
    }
    const { inspectStoredCompletion } = require(process.env.MRNODE_COMPLETION_PARSER);
    const db = new PrismaClient();
    let after = values.after, done = false, scanned = 0, found = 0, written = 0, skippedChanged = 0;
    const missingBreakdown = { noDetail: 0, unreadable: 0, noConfirmedEvent: 0 };
    try {
        for (let batch = 0; batch < batches; batch++) {
            const scope = {
                status: 'CLEARED', xmlData: { not: null }, NOT: { xmlData: '' },
                company: { isActive: true, deletedAt: null, userCompanies: { some: { isActive: true, user: { email: { not: 'test@gmail.com' } } } } },
                ...(values['company-id'] ? { companyId: values['company-id'] } : {}),
            };
            const rows = await db.$transaction(async tx => {
                await tx.$executeRaw`SET TRANSACTION READ ONLY`;
                await tx.$executeRaw`SET LOCAL statement_timeout = '15s'`;
                if (inspectMissing) {
                    const missing = await tx.declaration.findMany({
                        where: { ...scope, id: { gt: after }, summary: { is: null } },
                        orderBy: { id: 'asc' }, take: size, select: { id: true, xmlData: true, updatedAt: true },
                    });
                    return missing.map(declaration => ({ id: declaration.id, declaration }));
                }
                return tx.declarationSummary.findMany({
                    where: { id: { gt: after }, customsCompletedAt: null, declaration: scope },
                    orderBy: { id: 'asc' }, take: size,
                    select: { id: true, declaration: { select: { id: true, xmlData: true, updatedAt: true } } },
                });
            }, { timeout: 20_000 });
            for (const row of rows) {
                after = row.id;
                scanned++;
                const { state, completedAt } = inspectStoredCompletion(row.declaration.xmlData);
                if (!completedAt) {
                    if (state === 'no-detail') missingBreakdown.noDetail++;
                    else if (state === 'unreadable') missingBreakdown.unreadable++;
                    else missingBreakdown.noConfirmedEvent++;
                    continue;
                }
                found++;
                if (!values.apply) continue;
                const count = await db.$transaction(async tx => {
                    await tx.$executeRaw`SET LOCAL lock_timeout = '1500ms'`;
                    const [live] = await tx.$queryRaw`
                        SELECT "updatedAt", status FROM "Declaration"
                        WHERE id = ${row.declaration.id} AND EXISTS (SELECT 1 FROM "UserCompany" m JOIN "User" u ON u.id=m."userId"
                            WHERE m."companyId"="Declaration"."companyId" AND m."isActive" AND u.email<>'test@gmail.com') FOR UPDATE
                    `;
                    if (live?.status !== 'CLEARED' || live.updatedAt.getTime() !== row.declaration.updatedAt.getTime()) return 0;
                    // Do not create a summary or recalculate archive/Excel values or its updatedAt.
                    return tx.$executeRaw`UPDATE "DeclarationSummary" SET "customsCompletedAt" = ${completedAt.toISOString()}::timestamptz AT TIME ZONE 'UTC'
                        WHERE id = ${row.id} AND "declarationId" = ${row.declaration.id} AND "customsCompletedAt" IS NULL`;
                });
                if (count) written++;
                else skippedChanged++;
            }
            if (rows.length < size) { done = true; break; }
        }
        console.log(JSON.stringify({ mode: inspectMissing ? 'inspect-missing-summary' : values.apply ? 'apply' : 'dry-run', scanned, found, missing: scanned - found,
            missingBreakdown, written, skippedChanged, done, nextCursor: done ? null : after }));
    } finally { await db.$disconnect(); }
}

main().catch(error => { console.error('Completion backfill stopped:', error.code || error.name); process.exitCode = 1; });
