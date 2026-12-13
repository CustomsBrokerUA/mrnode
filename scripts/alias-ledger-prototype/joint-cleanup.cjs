// One-company operator preview and transaction. No web route, no Customs calls.
const { createHash } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const { listOnly, matchesStoredDetail, normalizeDeclarationType } = require('../dry-run-declaration-aliases.cjs');
const { planRelations } = require('./consolidation-relations.cjs');
const guid = x => x?.trim().toLowerCase() || '';
const mrn = x => x?.trim().toUpperCase() || '';
const ee = x => typeof x === 'string' && /^ІМ(?:\s*\/\s*\/\s*|\s+)ЕЕ$/u.test(x.trim().toUpperCase());
const day = x => x.toISOString().slice(0,10);
const plain = x => x?.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu,'') || '';
const digest = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const xml = x => x.trimStart().startsWith('<') ? x : JSON.parse(x).data61_1;
const sameType = (a,b) => {
    const t=normalizeDeclarationType(a);
    return !!t && t===normalizeDeclarationType(b);
};
function pickPair(rows,inspect) {
    const [a,b] = rows;
    if (rows.length !== 2 || a.status !== 'CLEARED' || b.status !== 'CLEARED' || day(a.date)!==day(b.date)) return null;
    if (rows.some(x=>!x.xmlData || Buffer.byteLength(x.xmlData)>262144 || x._count.comments!==0)) return null;
    const g=guid(a.customsId),m=mrn(a.mrn);
    if (!g || !m || rows.some(x=>guid(x.customsId)!==g||mrn(x.mrn)!==m||x.companyId!==a.companyId)) return null;
    const stored = x => matchesStoredDetail(x.xmlData,g,m);
    if (a.xmlData===b.xmlData && stored(a) && inspect(a.xmlData).state==='confirmed') {
        const [keep,drop]=[...rows].sort((x,y)=>y.updatedAt-x.updatedAt||x.id.localeCompare(y.id));
        const r1=planRelations(drop,keep),r2=planRelations(keep,drop);
        if (r1.reason||r2.reason||r1.archiveFields.some(x=>x!=='date')||r2.archiveFields.some(x=>x!=='date')||
            r1.summaryFields.length||r2.summaryFields.length||r1.codesNotOnFull||r2.codesNotOnFull) return null;
        return {kind:'identical',keep,drop};
    }
    const shorts=rows.filter(x=>listOnly(x.xmlData,g,m));
    if (shorts.length!==1) return null;
    const [drop]=shorts,keep=rows.find(x=>x.id!==drop.id);
    if(['customsValue','invoiceValueUah'].some(k=>Number(drop.summary?.[k]??0)!==0)) return null;
    if (!stored(keep) || drop.summary?.customsCompletedAt) return null;
    const ev=inspect(keep.xmlData);
    let kind;
    if (sameType(drop.summary?.declarationType,keep.summary?.declarationType) &&
        ev.state==='confirmed' && +ev.completedAt===+keep.summary?.customsCompletedAt) kind='short';
    else if (ee(drop.summary?.declarationType)&&ee(keep.summary?.declarationType)&&
        ev.state==='no-confirmed-event'&&!keep.summary?.customsCompletedAt) kind='ee';
    else return null;
    const r=planRelations(drop,keep);
    if(r.reason||r.archiveFields.some(x=>x!=='date')||r.codesNotOnFull) return null;
    for(const k of r.summaryFields){
        if(k==='declarationType'&&kind==='ee')continue;
        if(k==='transportDetails'){
            const x=plain(drop.summary?.transportDetails);
            if(x.length>=4&&plain(xml(keep.xmlData)).includes(x))continue;
            try {
                const embedded=JSON.parse(keep.xmlData)?.data60_1;
                if (guid(embedded?.guid)===g && mrn(embedded?.MRN)===m &&
                    embedded.trn_all===drop.summary?.transportDetails) continue;
            } catch { /* A direct XML record has no embedded list response. */ }
        }
        return null;
    }
    return {kind,keep,drop};
}

async function runJointCleanup(db,inspect,scope,mode='preview',approved) {
    const expected = scope.expected;
    if (!/^\d{8,10}$/.test(scope.code)||!scope.ownerId||!scope.operatorId||!expected||
        Object.keys(expected).length!==3||!['short','ee','identical'].every(k=>Number.isInteger(expected[k])&&expected[k]>=0)||
        !['preview','apply'].includes(mode)) throw Error('invalid-scope');
    const count=expected.short+expected.ee+expected.identical;
    if(count<1||count>80)throw Error('invalid-count');
    if(mode==='apply'&&(!/^[a-f0-9]{64}$/.test(approved?.digest??'')||!Number.isFinite(approved?.backupAt)||
        approved.backupAt>Date.now()||Date.now()-approved.backupAt>3600000)) throw Error('backup-or-preview-unverified');
    return db.$transaction(async tx=>{
        if(mode==='preview')await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '8s'`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
        const company=await tx.company.findFirst({where:{edrpou:scope.code,isActive:true,deletedAt:null},select:{id:true}});
        if(!company)throw Error('company-unavailable');
        const companyId=company.id;
        if(mode==='apply'){
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('mrnode:historical-alias:operator',0))::text`;
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'mrnode:declarations:'+companyId},0))::text`;
            await tx.$queryRaw`SELECT id FROM "Company" WHERE id=${companyId} FOR UPDATE`;
            await tx.$queryRaw`SELECT id FROM "UserCompany" WHERE "companyId"=${companyId} AND "userId"=${scope.ownerId} FOR UPDATE`;
            await tx.$queryRaw`SELECT id FROM "User" WHERE id=${scope.operatorId} FOR UPDATE`;
        }
        const owner=await tx.userCompany.findFirst({where:{companyId,userId:scope.ownerId,isActive:true,role:'OWNER',
            company:{edrpou:scope.code,isActive:true,deletedAt:null}},select:{id:true}});
        const operator=await tx.user.findFirst({where:{id:scope.operatorId,email:'andrii@brokerua.com'},select:{id:true}});
        if(!owner||!operator)throw Error('scope-or-role-denied');
        const [{armed}]=await tx.$queryRaw`SELECT EXISTS(SELECT 1 FROM "HistoricalAliasPilotControl" WHERE "companyId"=${companyId} AND "stoppedAt" IS NULL)
            OR EXISTS(SELECT 1 FROM "DeclarationAliasLedger" WHERE "companyId"=${companyId}) AS armed`;
        if(armed)throw Error('alias-pilot-active');
        const identifiers=await tx.declaration.findMany({where:{companyId},select:{id:true,customsId:true,mrn:true},take:30001});
        if(identifiers.length>30000)throw Error('archive-bound');
        const groups=new Map(),byGuid=new Map(),byMrn=new Map();
        for(const i of identifiers){
            const g=guid(i.customsId),m=mrn(i.mrn);
            if(g)byGuid.set(g,(byGuid.get(g)??0)+1);
            if(m)byMrn.set(m,(byMrn.get(m)??0)+1);
            if(g&&m){const k=JSON.stringify([g,m]);groups.set(k,[...(groups.get(k)??[]),i.id]);}
        }
        const duplicate=[...groups].filter(([,v])=>v.length>1);
        if(duplicate.length!==count)throw Error('candidate-count-changed');
        const ids=duplicate.flatMap(([k,v])=>{
            const [g,m]=JSON.parse(k);
            if(v.length!==2||byGuid.get(g)!==2||byMrn.get(m)!==2)throw Error('identifier-conflict');
            return v;
        });
        if(mode==='apply')await tx.$queryRaw`SELECT id FROM "Declaration" WHERE "companyId"=${companyId} AND id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
        const [{busy}]=await tx.$queryRaw`SELECT EXISTS(
            SELECT 1 FROM "DeletedDeclaration" x JOIN "Declaration" d ON d."companyId"=x."companyId"
            AND (lower(btrim(d."customsId"))=lower(btrim(x."customsId")) OR upper(btrim(d.mrn))=upper(btrim(x.mrn)))
            WHERE d.id IN (${Prisma.join(ids)}) AND x."companyId"=${companyId}
            UNION ALL SELECT 1 FROM "BackgroundSyncDetail" x JOIN "Declaration" d ON d."companyId"=x."companyId"
            AND lower(btrim(d."customsId"))=lower(btrim(x.guid)) WHERE d.id IN (${Prisma.join(ids)}) AND x."companyId"=${companyId}
            UNION ALL SELECT 1 FROM "DeclarationRestoreJob" x JOIN "Declaration" d ON d."companyId"=x."companyId"
            AND upper(btrim(d.mrn))=upper(btrim(x.mrn)) WHERE d.id IN (${Prisma.join(ids)}) AND x."companyId"=${companyId}
            AND x.status IN ('queued','running')
        ) AS busy`;
        if(busy)throw Error('active-work-or-marker');
        const rows=await tx.declaration.findMany({where:{companyId,id:{in:ids}},include:{
            summary:true,hsCodes:{select:{hsCode:true},orderBy:{hsCode:'asc'}},_count:{select:{comments:true}}
        }});
        const byId=new Map(rows.map(x=>[x.id,x]));
        if(rows.length!==ids.length)throw Error('scope-drift');
        const counts={short:0,ee:0,identical:0};
        const pairs=duplicate.map(([,ids])=>{
            const p=pickPair(ids.map(x=>byId.get(x)),inspect);
            if(!p)throw Error('unverified-pair');
            counts[p.kind]++;
            return p;
        }).sort((a,b)=>a.drop.id.localeCompare(b.drop.id));
        if(Object.keys(counts).some(k=>counts[k]!==expected[k]))throw Error('category-count-changed');
        const signature=digest([scope.code,companyId,scope.ownerId,scope.operatorId,pairs]);
        const identical=pairs.filter(p=>p.kind==='identical');
        const rawAmountsRemoved=identical.map(p=>({customs:p.drop.summary?.customsValue??0, invoice:p.drop.summary?.invoiceValueUah??0}));
        if(mode==='preview')return {counts,digest:signature,rawAmountsRemoved};
        if(approved.digest!==signature)throw Error('preview-changed');
        const removed=await tx.declaration.deleteMany({where:{companyId,id:{in:pairs.map(p=>p.drop.id)}}});
        const survivors=await tx.declaration.count({where:{companyId,id:{in:pairs.map(p=>p.keep.id)}}});
        if(removed.count!==count||survivors!==count)throw Error('postcondition-failed');
        await tx.operationLog.create({data:{operation:'HISTORICAL_DUPLICATE_SHORT_CLEANUP',status:'success',companyId,userId:operator.id,
            meta:{counts,digest:signature,backupAt:new Date(approved.backupAt).toISOString()},finishedAt:new Date()}});
        return {counts,removed:removed.count,survivors};
    },{isolationLevel:mode==='apply'?'ReadCommitted':'RepeatableRead',timeout:20000});
}
module.exports={pickPair,runJointCleanup};
