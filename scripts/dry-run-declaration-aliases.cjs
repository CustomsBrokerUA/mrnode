const { parseArgs } = require('node:util');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { Prisma, PrismaClient } = require('@prisma/client');
const { planRelations } = require('./alias-ledger-prototype/consolidation-relations.cjs');

function options(values) {
    const dsn = new URL(process.env.DATABASE_URL ?? 'postgresql://127.0.0.1:1/disabled');
    if (!['postgres:', 'postgresql:'].includes(dsn.protocol) ||
        dsn.hostname !== '127.0.0.1' || dsn.pathname !== '/mrnode_duplicate_dry_run' ||
        dsn.search || dsn.hash) throw new Error('Use an isolated local restore named mrnode_duplicate_dry_run.');
    if (!/^[\w-]{1,128}$/.test(values['company-id'] ?? '')) throw new Error('Choose one explicit company.');
    const validDay = x => /^\d{4}-\d{2}-\d{2}$/.test(x ?? '') &&
        Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x;
    if (!!values.from !== !!values.to || (values.from && (!validDay(values.from) || !validDay(values.to) || values.from > values.to))) {
        throw new Error('Provide an inclusive from/to period, or omit both.');
    }
    const max = Number(values['max-pairs']);
    if (!Number.isInteger(max) || max < 1 || max > 80) throw new Error('Invalid candidate bound.');
    return { companyId: values['company-id'], from: values.from, to: values.to, max,
        countRelations: values['count-relations'] === true };
}

const boundarySpace = Prisma.raw(String.raw`U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff'`);
const listOnly = (raw,guid,mrn) => {
    if (typeof raw !== 'string') return false;
    try {
        const row = JSON.parse(raw);
        return !!row && typeof row === 'object' && !Array.isArray(row) &&
            !!row.data60_1 && typeof row.data60_1 === 'object' && !Array.isArray(row.data60_1) &&
            normalizeGuid(row.data60_1.guid) === guid && normalizeMrn(row.data60_1.MRN) === mrn &&
            (row.data61_1 == null || (typeof row.data61_1 === 'string' && !row.data61_1.trim()));
    } catch { return false; }
};
const normalizeGuid=value=>typeof value==='string'?value.trim().toLowerCase():null;
const normalizeMrn=value=>typeof value==='string'?value.trim().toUpperCase():null;
// 60.1 summaries use spaces; full detail may use slashes. Require all three
// valid components, and do not transliterate or merge any different code.
const normalizeDeclarationType=value=>{
    if(typeof value!=='string') return null;
    const m=value.trim().toUpperCase().match(/^([A-ZА-ЯІЇЄҐ]{2})(?:\s*\/\s*|\s+)([0-9]{2})(?:\s*\/\s*|\s+)([A-ZА-ЯІЇЄҐ]{2})$/u);
    return m ? m.slice(1).join('/') : null;
};
const xmlParser = new XMLParser({parseTagValue:false,removeNSPrefix:true,processEntities:false});
function matchesStoredDetail(raw,guid,mrn) {
    if(typeof raw!=='string') return false;
    try {
        const xml=raw.trimStart().startsWith('<') ? raw : JSON.parse(raw)?.data61_1;
        if(typeof xml!=='string' || XMLValidator.validate(xml)!==true) return false;
        const ccd=xmlParser.parse(xml)?.ccd;
        if(!ccd || Array.isArray(ccd)) return false;
        const xmlGuid=normalizeGuid(ccd.guid ?? ccd.GUID);
        return (!xmlGuid || xmlGuid===guid) && normalizeMrn(ccd.MRN ?? ccd.mrn)===mrn;
    } catch { return false; }
}
const sameStamp = (a,b) => !!a && !!b && a.getTime() === b.getTime();

// Internal reader. Only the loopback-gated rehearsal may collect candidate IDs;
// the normal dry-run never emits them. Its caller owns the transaction.
async function inspectInTransaction(tx, inspectStoredCompletion, {companyId, from, to, max, countRelations}, collect) {
        const company = await tx.company.findFirst({where:{
            id:companyId,isActive:true,deletedAt:null,userCompanies:{some:{isActive:true}},
        },select:{syncSettings:true}});
        if (!company) throw new Error('Company scope unavailable.');
        const showEe = company.syncSettings?.showEeDeclarations === true;
        const rows = await tx.$queryRaw(Prisma.sql`
            WITH norm AS MATERIALIZED (
                SELECT d.id, nullif(lower(btrim(d."customsId",${boundarySpace}) COLLATE "C"),'') AS guid,
                    nullif(upper(btrim(d.mrn,${boundarySpace}) COLLATE "C"),'') AS mrn
                FROM "Declaration" d WHERE d."companyId"=${companyId}
            ), candidates AS (
                SELECT guid,mrn,count(*)::int AS size FROM norm
                WHERE guid IS NOT NULL AND mrn IS NOT NULL
                GROUP BY guid,mrn HAVING count(*)>1 ORDER BY guid,mrn LIMIT ${max+1}
            ), guid_counts AS (
                SELECT guid,count(*)::int AS size FROM norm WHERE guid IN (SELECT guid FROM candidates) GROUP BY guid
            ), mrn_counts AS (
                SELECT mrn,count(*)::int AS size FROM norm WHERE mrn IN (SELECT mrn FROM candidates) GROUP BY mrn
            )
            SELECT p.guid,p.mrn,p.size,g.size AS "guidSize",m.size AS "mrnSize", d.id,d.date,d.status,d."updatedAt" AS "recordVersion", s."registeredDate" AS "registeredDate",
                s."customsValue" AS "customsValue", s."invoiceValueUah" AS "invoiceValueUah",
                CASE WHEN octet_length(d."xmlData")<=262144 THEN d."xmlData" END AS raw,
                s."customsCompletedAt" AS "completion", s."declarationType" AS "type",
                EXISTS(SELECT 1 FROM "DeclarationComment" c WHERE c."declarationId"=d.id) AS "hasComments",
                EXISTS(SELECT 1 FROM "DeclarationHsCode" h WHERE h."declarationId"=d.id) AS "hasHsCodes",
                s.id IS NOT NULL AS "hasSummary",
                EXISTS(SELECT 1 FROM "BackgroundSyncDetail" q WHERE q."companyId"=${companyId}
                    AND lower(btrim(q.guid,${boundarySpace}) COLLATE "C")=p.guid)
                OR EXISTS(SELECT 1 FROM "DeclarationRestoreJob" r WHERE r."companyId"=${companyId} AND r.status IN ('queued','running')
                    AND upper(btrim(r.mrn,${boundarySpace}) COLLATE "C")=p.mrn)
                OR EXISTS(SELECT 1 FROM "DeletedDeclaration" x WHERE x."companyId"=${companyId}
                    AND (lower(btrim(x."customsId",${boundarySpace}) COLLATE "C")=p.guid
                        OR upper(btrim(x.mrn,${boundarySpace}) COLLATE "C")=p.mrn)) AS busy
            FROM candidates p JOIN guid_counts g USING (guid) JOIN mrn_counts m USING (mrn)
            LEFT JOIN norm n ON p.size=2 AND p.guid=n.guid AND p.mrn=n.mrn
            LEFT JOIN "Declaration" d ON d.id=n.id LEFT JOIN "DeclarationSummary" s ON s."declarationId"=d.id
            ORDER BY p.guid,p.mrn,d.id
        `);
        const grouped = new Map();
        for (const r of rows) {
            const key = JSON.stringify([r.guid,r.mrn]);
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key).push(r);
        }
        if (grouped.size > max) return {mode:'dry-run', incomplete:true, reason:'candidate-bound-exceeded'};
        const counts = { candidates:grouped.size, eligible:0, identityConflict:0, blockedByWorkOrMarker:0,
            statusOrTypeUncertain:0, evidenceUncertain:0, changedArchiveDay:0, withPreservedRelations:0 };
        const excluded = [];
        const relationPairs = [];
        for(const pair of grouped.values()) {
            const head = pair[0];
            if (pair.length!==2 || head.size!==2 || head.guidSize!==2 || head.mrnSize!==2) {counts.identityConflict++; continue;}
            if (pair.some(r=>r.busy)) {counts.blockedByWorkOrMarker++; continue;}
            const [typeA,typeB] = pair.map(row=>normalizeDeclarationType(row.type));
            if (pair.some(r=>r.status!=='CLEARED') || typeA===null || typeB===null || typeA!==typeB) {
                counts.statusOrTypeUncertain++; continue;
            }
            const winners=pair.filter(r=>r.completion && matchesStoredDetail(r.raw,r.guid,r.mrn) && sameStamp(r.completion,inspectStoredCompletion(r.raw).completedAt));
            const losers=pair.filter(r=>!r.completion && listOnly(r.raw,r.guid,r.mrn));
            if(winners.length!==1 || losers.length!==1) {counts.evidenceUncertain++; continue;}
            const [winner]=winners,[loser]=losers;
            counts.eligible++;
            if (winner.date.toISOString().slice(0,10)!==loser.date.toISOString().slice(0,10)) counts.changedArchiveDay++;
            if (loser.hasComments || loser.hasHsCodes || loser.hasSummary) counts.withPreservedRelations++;
            excluded.push(loser.id);
            if (countRelations) relationPairs.push([loser.id,winner.id]);
            if (collect) collect({short:loser,full:winner});
        }
        let relations;
        if (countRelations) {
            const comparisons = await tx.declaration.findMany({
                where:{companyId,id:{in:relationPairs.flat()}},
                select:{id:true,companyId:true,date:true,declarantName:true,senderName:true,recipientName:true,
                    summary:true,hsCodes:{select:{hsCode:true}},_count:{select:{comments:true}}},
            });
            const records = new Map(comparisons.map(x=>[x.id,x]));
            relations = { checked:0, ready:0, archiveDateOnly:0, archiveNameDifferent:0,
                summaryDifferent:0, goodsCodesMissing:0, shortWithComments:0 };
            for (const [shortId,fullId] of relationPairs) {
                const short = records.get(shortId), full = records.get(fullId);
                if (!short || !full) throw new Error('Scoped comparison unavailable.');
                const result = planRelations(short,full);
                if (result.reason) throw new Error('Scoped comparison unavailable.');
                relations.checked++;
                const hasComments = short._count.comments > 0;
                if (result.eligible && !hasComments) relations.ready++;
                if (result.archiveFields.some(x=>x !== 'date')) relations.archiveNameDifferent++;
                if (result.summaryFields.length) relations.summaryDifferent++;
                if (result.codesNotOnFull) relations.goodsCodesMissing++;
                if (hasComments) relations.shortWithComments++;
                if (result.archiveFields.length === 1 && result.archiveFields[0] === 'date' &&
                    !result.summaryFields.length && !result.codesNotOnFull && !hasComments) relations.archiveDateOnly++;
            }
        }
        const range = col => from ? Prisma.sql`(${col})::date BETWEEN ${from}::date AND ${to}::date` : Prisma.sql`true`;
        const [metrics] = await tx.$queryRaw(Prisma.sql`
            WITH model AS (
                SELECT d.id, d.status, d.date, s."registeredDate", s."customsCompletedAt",
                    COALESCE(s."customsValue",0)::numeric AS customs, COALESCE(s."invoiceValueUah",0)::numeric AS invoice,
                    NOT (d.id=ANY(${excluded}::text[])) AS keep
                FROM "Declaration" d LEFT JOIN "DeclarationSummary" s ON s."declarationId"=d.id
                WHERE d."companyId"=${companyId}
                    AND (${showEe} OR right(trim(coalesce(s."declarationType",'')),2)<>'ЕЕ')
            ), lens AS (
                SELECT 'archiveDateOrRegistration' AS key, * FROM model
                    WHERE ${range(Prisma.sql`date`)} OR (${range(Prisma.sql`"registeredDate"`)})
                UNION ALL SELECT 'overviewRegistration', * FROM model
                    WHERE status='CLEARED' AND ${range(Prisma.sql`coalesce("registeredDate",date)`)}
                UNION ALL SELECT 'overviewCompletion', * FROM model
                    WHERE status='CLEARED' AND "customsCompletedAt" IS NOT NULL AND ${range(Prisma.sql`"customsCompletedAt"`)}
            ), totals AS (
                SELECT key, count(*)::int AS "beforeRows", count(*) FILTER (WHERE keep)::int AS "afterRows",
                    sum(customs)::text AS "beforeCustoms", COALESCE(sum(customs) FILTER (WHERE keep),0)::text AS "afterCustoms",
                    sum(invoice)::text AS "beforeInvoice", COALESCE(sum(invoice) FILTER (WHERE keep),0)::text AS "afterInvoice"
                FROM lens GROUP BY key
            ), dated AS (
                SELECT 'archiveDateOrRegistration' AS key, date AS day, id, customs, invoice, keep
                    FROM model WHERE ${range(Prisma.sql`date`)}
                UNION ALL SELECT 'archiveDateOrRegistration', "registeredDate", id, customs, invoice, keep
                    FROM model WHERE "registeredDate" IS NOT NULL AND ${range(Prisma.sql`"registeredDate"`)}
                UNION ALL SELECT 'overviewRegistration', coalesce("registeredDate",date), id, customs, invoice, keep
                    FROM lens WHERE key='overviewRegistration'
                UNION ALL SELECT 'overviewCompletion', "customsCompletedAt", id, customs, invoice, keep
                    FROM lens WHERE key='overviewCompletion'
            ), month_rows AS (
                SELECT DISTINCT key, to_char(day,'YYYY-MM') AS month, id, customs, invoice, keep FROM dated
            ), monthly AS (
                SELECT key, month, count(*)::int AS "beforeRows", count(*) FILTER (WHERE keep)::int AS "afterRows",
                    sum(customs)::text AS "beforeCustoms", COALESCE(sum(customs) FILTER (WHERE keep),0)::text AS "afterCustoms",
                    sum(invoice)::text AS "beforeInvoice", COALESCE(sum(invoice) FILTER (WHERE keep),0)::text AS "afterInvoice"
                FROM month_rows GROUP BY key,month HAVING bool_or(NOT keep)
            )
            SELECT (SELECT jsonb_object_agg(key,to_jsonb(totals)-'key') FROM totals) AS report,
                COALESCE((SELECT jsonb_agg(to_jsonb(monthly) ORDER BY key,month) FROM monthly),'[]'::jsonb) AS "changedMonths"
        `);
        const empty={beforeRows:0,afterRows:0,beforeCustoms:'0',afterCustoms:'0',beforeInvoice:'0',afterInvoice:'0'};
        return {mode:'dry-run', incomplete:false, counts, ...(relations ? {relations} : {}), metrics:{
            archiveDateOrRegistration:empty,overviewRegistration:empty,overviewCompletion:empty,...metrics?.report,
        }, changedMonths:metrics?.changedMonths ?? []};
}
async function dryRun(db, inspectStoredCompletion, scope) {
    return db.$transaction(async tx => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
        return inspectInTransaction(tx,inspectStoredCompletion,scope);
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead,timeout:20_000});
}

async function main() {
    const {values}=parseArgs({options:{
        'company-id':{type:'string'},'count-relations':{type:'boolean'},from:{type:'string'},to:{type:'string'},'max-pairs':{type:'string',default:'64'},
    }});
    const config=options(values);
    const db=new PrismaClient();
    try {
        const {inspectStoredCompletion}=require(process.env.MRNODE_COMPLETION_PARSER);
        console.log(JSON.stringify(await dryRun(db,inspectStoredCompletion,config)));
    } finally { await db.$disconnect(); }
}
if(require.main===module) main().catch(()=>{ console.error('Duplicate dry-run stopped safely. Use an isolated local company snapshot and valid bounds.'); process.exitCode=1; });
module.exports={dryRun,options,listOnly,matchesStoredDetail,normalizeDeclarationType,inspectInTransaction};
