// One-time, demo-only data refresh. No provider requests, no users/companies modified.
const { createHash } = require('node:crypto');
const { XMLValidator } = require('fast-xml-parser');
const { demoDeclarationFixtures } = require('./demo-declaration-fixtures.cjs');

const name = 'ДЕМО: ТОВ "ТрансЛогістик Плюс"';
const email = 'test@gmail.com';
const scope = { name, edrpou:'00000000', isActive:true, deletedAt:null };
const opts = { maxWait: 5000, timeout: 25000 };

async function refresh(db, { mode = 'preview', asOf, digest, backupAt } = {}) {
    const apply = mode === 'apply';
    if (!apply && mode !== 'preview') throw Error('invalid-mode');
    if (apply && (!/^[a-f0-9]{64}$/.test(digest ?? '') ||
        !Number.isFinite(+backupAt) || +backupAt > Date.now() || Date.now() - +backupAt > 3600000))
        throw Error('fresh-backup-and-preview-required');
    const proposed = demoDeclarationFixtures(asOf);
    return db.$transaction(async tx => {
        if (!apply) {
            await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
        }
        await tx.$executeRaw`SET LOCAL lock_timeout='2s'`;
        await tx.$executeRaw`SET LOCAL statement_timeout='8s'`;
        const target = await tx.company.findFirst({ where:scope, select:{id:true} });
        if (!target) throw Error('not-the-demo-company');
        const companyId = target.id;
        if (apply) {
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'mrnode:declarations:'+companyId},0))::text`;
            await tx.$queryRaw`SELECT id FROM "Company" WHERE id=${companyId} FOR UPDATE`;
            await tx.$queryRaw`SELECT m.id FROM "UserCompany" m JOIN "User" u ON u.id=m."userId" WHERE m."companyId"=${companyId} ORDER BY m.id FOR UPDATE OF m,u`;
        }
        const company = await tx.company.findFirst({
            where:{...scope,id:companyId},
            select:{userCompanies:{take:2, select:{role:true,isActive:true,user:{select:{email:true}}}}},
        });
        const members = company?.userCompanies;
        if (members?.length !== 1 || members[0].role !== 'OWNER' || !members[0].isActive || members[0].user.email !== email)
            throw Error('company-membership-not-demo-only');
        if (await tx.syncJob.count({where:{companyId,status:'processing'}}) ||
            await tx.declarationRestoreJob.count({where:{companyId,status:{in:['queued','processing','running']}}}))
            throw Error('demo-sync-or-restore-in-progress');
        if (apply) await tx.$queryRaw`SELECT id FROM "Declaration" WHERE "companyId"=${companyId} ORDER BY id FOR UPDATE`;
        const records = await tx.declaration.findMany({
            where:{companyId}, take:31, orderBy:{id:'asc'},
            select:{id:true, mrn:true, customsId:true, status:true, xmlData:true, updatedAt:true,
                summary:{select:{id:true,updatedAt:true,declarationType:true,customsCompletedAt:true}}},
        });
        if (records.length !== 30) throw Error('not-exactly-30-demo-records');
        const used = new Set();
        const jobs = records.map(rec => {
            const hit = /^GUID-RICH-DEMO-(0|[1-9]\d?)$/.exec(rec.customsId??'');
            const n = hit ? Number(hit[1]) : -1;
            if (!proposed[n] || used.has(n) || rec.status !== 'CLEARED' ||
                !rec.summary?.customsCompletedAt || !/^ІМ\s*\/\s*40\s*\/\s*ДЕ$/u.test(rec.summary.declarationType??''))
                throw Error('original-fixture-identity-changed');
            used.add(n);
            const old = JSON.parse(rec.xmlData??'null');
            if (old?.data60_1?.guid !== rec.customsId || old.data60_1.MRN !== rec.mrn ||
                typeof old.data61_1 !== 'string' || !old.data61_1.includes('<!-- MRNODE_DEMO_FIXTURE -->') ||
                !old.data61_1.includes('<guid>'+rec.customsId+'</guid>'))
                throw Error('original-fixture-marker-missing');
            const { customsId, summary, xmlData, ...declaration } = proposed[n];
            // Keep both the record UUID and the old synthetic GUID; URLs and comments are unchanged.
            const next = JSON.parse(xmlData);
            next.data60_1.guid = rec.customsId;
            next.data61_1 = next.data61_1.replace('<guid>'+customsId+'</guid>', '<guid>'+rec.customsId+'</guid>');
            if (XMLValidator.validate(next.data61_1)!==true) throw Error('invalid-replacement-fixture');
            const hs = [...new Set([...next.data61_1.matchAll(/<ccd_33_01>(\d{10})<\/ccd_33_01>/g)].map(x=>x[1]))];
            if (hs.length !== summary.totalItems) throw Error('missing-commodity-code');
            return { rec, declaration:{...declaration,xmlData:JSON.stringify(next)}, summary, hs, index:n };
        });
        const mrns = jobs.map(j=>j.declaration.mrn);
        if (new Set(mrns).size!==30 || await tx.declaration.count({where:{mrn:{in:mrns}}}))
            throw Error('replacement-mrn-already-exists');
        const fingerprint = createHash('sha256').update(JSON.stringify([companyId,jobs])).digest('hex');
        const stats = { declarations:jobs.length, goods:jobs.reduce((a,j)=>a+j.summary.totalItems,0) };
        if (!apply) return { ...stats, fingerprint };
        if (digest !== fingerprint) throw Error('preview-changed');
        for (const j of jobs) {
            const d = await tx.declaration.updateMany({
                where:{id:j.rec.id, companyId, updatedAt:j.rec.updatedAt}, data:j.declaration,
            });
            const s = await tx.declarationSummary.updateMany({
                where:{id:j.rec.summary.id, declarationId:j.rec.id, updatedAt:j.rec.summary.updatedAt}, data:j.summary,
            });
            if (d.count!==1||s.count!==1) throw Error('demo-row-changed');
            await tx.declarationHsCode.deleteMany({ where:{declarationId:j.rec.id} });
            const inserted = await tx.declarationHsCode.createMany({ data:j.hs.map(hsCode=>({declarationId:j.rec.id,hsCode})) });
            if (inserted.count!==j.hs.length) throw Error('commodity-index-mismatch');
        }
        if (await tx.declaration.count({where:{companyId,mrn:{in:mrns}}})!==30) throw Error('after-count-mismatch');
        await tx.operationLog.create({ data:{companyId, operation:'DEMO_FIXTURE_REFRESH', status:'success',
            meta:{...stats,fingerprint,backupAt:backupAt.toISOString()},finishedAt:new Date()} });
        const newest = jobs.find(j=>j.index===29);
        return { ...stats, retainedArchiveLinks:true, newest:{id:newest.rec.id,mrn:newest.declaration.mrn} };
    },opts);
}

module.exports={refresh};
if (require.main===module) {
    const { PrismaClient } = require('@prisma/client');
    const [, , mode='preview', asOf, digest, backupAt] = process.argv;
    const db=new PrismaClient();
    refresh(db,{mode,asOf:new Date(asOf),digest,backupAt:new Date(backupAt)})
        .then(x=>console.log(JSON.stringify(x)))
        .catch(e=>{ console.error('Demo refresh stopped:', /^[a-z-]+$/.test(e.message)?e.message:'database-or-fixture-error'); process.exitCode=1; })
        .finally(()=>db.$disconnect());
}
