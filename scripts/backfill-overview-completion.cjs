const { parseArgs } = require('node:util');
const { PrismaClient } = require('@prisma/client');
require('dotenv/config');

async function main() {
    const { values } = parseArgs({ options: {
        'company-id': { type: 'string' }, 'all-companies': { type: 'boolean' },
        'after': { type: 'string', default: '' }, 'size': { type: 'string', default: '25' },
        'batches': { type: 'string', default: '4' }, 'apply': { type: 'boolean' },
    } });
    const size = Number(values.size), batches = Number(values.batches);
    if (Boolean(values['company-id']) === Boolean(values['all-companies']) ||
        !Number.isInteger(size) || size < 1 || size > 100 ||
        !Number.isInteger(batches) || batches < 1 || batches > 20 || values.after.length > 128) {
        throw new Error('Choose --company-id ID or --all-companies, --size 1–100, --batches 1–20 and optional --after cursor.');
    }
    const { customsCompletionFromStoredDetail } = require(process.env.MRNODE_COMPLETION_PARSER);
    const db = new PrismaClient();
    let after = values.after, done = false, scanned = 0, found = 0, written = 0, skippedChanged = 0;
    try {
        for (let batch = 0; batch < batches; batch++) {
            const rows = await db.declarationSummary.findMany({
                where: { id: { gt: after }, customsCompletedAt: null,
                    declaration: { status: 'CLEARED', xmlData: { not: null }, ...(values['company-id'] ? { companyId: values['company-id'] } : {}) } },
                orderBy: { id: 'asc' }, take: size,
                select: { id: true, declaration: { select: { id: true, xmlData: true, updatedAt: true } } },
            });
            for (const row of rows) {
                after = row.id;
                scanned++;
                const completedAt = customsCompletionFromStoredDetail(row.declaration.xmlData);
                if (!completedAt) continue;
                found++;
                if (!values.apply) continue;
                const count = await db.$transaction(async tx => {
                    const [live] = await tx.$queryRaw`
                        SELECT "updatedAt", status FROM "Declaration"
                        WHERE id = ${row.declaration.id} FOR UPDATE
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
        console.log(JSON.stringify({ mode: values.apply ? 'apply' : 'dry-run', scanned, found, missing: scanned - found,
            written, skippedChanged, done, nextCursor: done ? null : after }));
    } finally { await db.$disconnect(); }
}

main().catch(error => { console.error('Completion backfill stopped:', error.code || error.name); process.exitCode = 1; });
