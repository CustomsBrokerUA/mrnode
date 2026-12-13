// Demo-only job. No external calls, credentials, identifiers, or payloads in output.
const { createHash } = require('node:crypto');
const { XMLValidator } = require('fast-xml-parser');
const demoEmail='test@gmail.com';
const demoName='ДЕМО: ТОВ "ТрансЛогістик Плюс"';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

function addDemoCompletion(raw,registeredDate,seed,inspect) {
    if(typeof raw!=='string'||Buffer.byteLength(raw)>262144||
        !(registeredDate instanceof Date)||!Number.isFinite(+registeredDate)||
        inspect(raw).state!=='no-confirmed-event')throw Error('unexpected-demo-input');
    const direct=raw.trimStart().startsWith('<');
    const envelope=direct?null:JSON.parse(raw);
    const xml=direct?raw:envelope?.data61_1;
    if(typeof xml!=='string'||XMLValidator.validate(xml)!==true||
        !/<ccd(?:\s[^<>]*|)>[\s\S]*<\/ccd>\s*$/.test(xml))throw Error('unsupported-demo-xml');
    const minutes=18+parseInt(digest(seed).slice(0,4),16)%130;
    const completedAt=new Date(+registeredDate+minutes*60000);
    const t=completedAt.toISOString().replace(/[-:]/g,'').slice(0,15);
    const event='<ccd_proc><proc_name>Завершення митного оформлення</proc_name><pr_date>'+t+
        '</pr_date><pr_user>DEMO</pr_user><pr_pib>Демонстраційний запис</pr_pib></ccd_proc>';
    const patched=xml.replace(/<\/ccd>(\s*)$/, '<!-- MRNODE_DEMO_FIXTURE -->'+event+'</ccd>$1');
    const xmlData=direct?patched:JSON.stringify({...envelope,data61_1:patched});
    if(XMLValidator.validate(patched)!==true||+inspect(xmlData).completedAt!==+completedAt)throw Error('demo-event-not-replayable');
    return {xmlData,completedAt};
}

async function updateDemoDates(db,inspect,{mode='preview',approvedDigest,backupAt}={}) {
    if(!['preview','apply'].includes(mode))throw Error('invalid-mode');
    if(mode==='apply'&&(!/^[a-f0-9]{64}$/.test(approvedDigest??'')||!Number.isFinite(backupAt)||
        Date.now()-backupAt<0||Date.now()-backupAt>3600000))throw Error('backup-or-preview-unverified');
    return db.$transaction(async tx=>{
        if(mode==='preview')await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '8s'`;
        const companies=await tx.company.findMany({where:{name:demoName,isActive:true,deletedAt:null},select:{id:true},take:2});
        if(companies.length!==1)throw Error('demo-company-scope');
        const companyId=companies[0].id;
        if(mode==='apply'){
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'mrnode:declarations:'+companyId},0))::text`;
            await tx.$queryRaw`SELECT id FROM "Company" WHERE id=${companyId} AND name=${demoName} AND "isActive" AND "deletedAt" IS NULL FOR UPDATE`;
            await tx.$queryRaw`SELECT uc.id FROM "UserCompany" uc JOIN "User" u ON u.id=uc."userId"
                WHERE uc."companyId"=${companyId} ORDER BY uc.id FOR UPDATE OF uc,u`;
        }
        const company=await tx.company.findFirst({where:{id:companyId,name:demoName,isActive:true,deletedAt:null},
            select:{userCompanies:{where:{isActive:true},take:2,select:{role:true,user:{select:{email:true}}}}}});
        const active=company?.userCompanies??[];
        if(active.length!==1||active[0].role!=='OWNER'||active[0].user.email!==demoEmail)throw Error('not-demo-only');
        const declarations=await tx.declaration.findMany({where:{companyId},take:31,orderBy:{id:'asc'},
            select:{id:true,status:true,xmlData:true,updatedAt:true,summary:{select:{id:true,declarationType:true,registeredDate:true,customsCompletedAt:true}}}});
        if(declarations.length!==30)throw Error('demo-count-changed');
        const changes=declarations.map(r=>{
            if(r.status!=='CLEARED'||!r.summary?.registeredDate||r.summary.customsCompletedAt||
                !/^ІМ\s*\/\s*40\s*\/\s*ДЕ$/u.test(r.summary.declarationType??''))throw Error('demo-shape-changed');
            return {row:r,...addDemoCompletion(r.xmlData,r.summary.registeredDate,r.id,inspect)};
        });
        const fingerprint=digest([companyId,changes]);
        if(mode==='preview')return {matched:30,digest:fingerprint};
        if(fingerprint!==approvedDigest)throw Error('demo-preview-changed');
        for(const {row,xmlData,completedAt} of changes){
            const d=await tx.declaration.updateMany({where:{id:row.id,companyId,updatedAt:row.updatedAt},data:{xmlData}});
            const s=await tx.declarationSummary.updateMany({where:{id:row.summary.id,declarationId:row.id,customsCompletedAt:null},data:{customsCompletedAt:completedAt}});
            if(d.count!==1||s.count!==1)throw Error('demo-row-drift');
        }
        await tx.operationLog.create({data:{operation:'DEMO_COMPLETION_FIXTURES',status:'success',companyId,
            meta:{count:30,digest:fingerprint,backupAt:new Date(backupAt).toISOString()},finishedAt:new Date()}});
        return {updated:30};
    },{isolationLevel:mode==='preview'?'RepeatableRead':'ReadCommitted',timeout:18000});
}
module.exports={addDemoCompletion,updateDemoDates};
