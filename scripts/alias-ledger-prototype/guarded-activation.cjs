// Kept separate from the empty-schema release. No external Customs calls.
const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const { inspectInTransaction } = require('../dry-run-declaration-aliases.cjs');

// Match the exact account authorized by src/actions/admin-moderation.ts.
const ADMIN_EMAIL='andrii@brokerua.com';
const safeId=/^[\w-]{1,128}$/;
const utc=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const shortTime=15*60*1000, twoDays=48*60*60*1000;
const deny=reason=>({ok:false,reason});
const hash=text=>createHash('sha256').update(text).digest('hex');
const proof=(key,material)=>createHmac('sha256',key).update(JSON.stringify(material)).digest('hex');
const match=(left,right)=>typeof left==='string' && /^[a-f0-9]{64}$/.test(left) &&
    timingSafeEqual(Buffer.from(left,'hex'),Buffer.from(right,'hex'));
const redactedRow=r=>[
    r.id,r.guid,r.mrn,r.status,r.type,r.date,r.completion,r.recordVersion,r.registeredDate,
    r.customsValue,r.invoiceValueUah,r.hasComments,r.hasHsCodes,r.hasSummary,r.busy,hash(r.raw),
];

function settings(env, now, stop) {
    // Explicit operator arming, authorization and migration/guard verification
    // are separate from the read flag. No implicit use of test or dev data.
    const local=env.NODE_ENV==='test' && env.MRNODE_LOCAL_ALIAS_MUTATION_GUARD==='1' &&
        /^postgres(?:ql)?:\/\/[^/?#]+@127\.0\.0\.1:\d+\/mrnode_duplicate_dry_run$/.test(env.DATABASE_URL??'');
    if (!local && (env.MRNODE_HISTORICAL_ALIAS_OPERATOR!=='armed' ||
        env.MRNODE_HISTORICAL_ALIAS_LEDGER_READY!=='1' || env.NODE_ENV!=='production')) return null;
    const configuredCompany=env.MRNODE_HISTORICAL_ALIAS_COMPANY_CODE;
    const untilRaw=env.MRNODE_HISTORICAL_ALIAS_PILOT_UNTIL;
    if (!/^(?:\d{8}|\d{10})$/.test(configuredCompany??'')) return null;
    if (stop) return {companyCode:configuredCompany};
    if (env.MRNODE_HISTORICAL_ALIAS_PILOT!=='1') return null;
    if (!utc.test(untilRaw??'')) return null;
    const end=Date.parse(untilRaw), left=end-now;
    if (!Number.isFinite(left) || left<=0 || left>twoDays || new Date(end).toISOString()!==untilRaw.replace(/Z$/,'.000Z')) return null;
    return {companyCode:configuredCompany,untilRaw,end};
}

function idsValid(scope, stop) {
    return safeId.test(scope?.companyId??'') && safeId.test(scope?.operatorId??'') &&
        (stop || (safeId.test(scope?.ownerId??'') && Number.isInteger(scope?.expectedPairs) &&
         scope.expectedPairs>=1 && scope.expectedPairs<=32));
}

async function authorize(tx, scope, cfg, stop) {
    const operator=await tx.user.findFirst({where:{id:scope.operatorId,email:ADMIN_EMAIL},select:{id:true,sessionVersion:true}});
    if (!operator) return null;
    const company=await tx.company.findFirst({where:{id:scope.companyId,edrpou:cfg.companyCode,
        ...(stop?{}:{isActive:true,deletedAt:null,userCompanies:{some:{userId:scope.ownerId,role:'OWNER',isActive:true}}})},
        select:{id:true}});
    return company?operator:null;
}

async function snapshot(tx, inspect, scope, cfg, sessionVersion, deadline, key) {
    const pairs=[];
    const report=await inspectInTransaction(tx,inspect,{companyId:scope.companyId,max:80},p=>pairs.push(p));
    if (report.incomplete || pairs.length!==scope.expectedPairs) return null;
    // Keep the exact pair membership/order, even if the aggregate counts are the same.
    const sorted=pairs.sort((a,b)=>a.short.id<b.short.id?-1:a.short.id>b.short.id?1:0);
    const digest=proof(key,['historical-alias-activation-v1',scope.companyId,scope.ownerId,scope.operatorId,
        sessionVersion,cfg.companyCode,cfg.untilRaw,scope.expectedPairs,deadline,
        sorted.map(p=>[redactedRow(p.short),redactedRow(p.full)]),report]);
    return {pairs:sorted,report,digest};
}

async function record(tx, scope, action, count) {
    await tx.operationLog.create({data:{
        operation:action,status:'success',companyId:scope.companyId,userId:scope.operatorId,
        finishedAt:new Date(),meta:{pairCount:count},
    }});
}

async function currentState(tx) {
    return (await tx.$queryRaw`SELECT "companyId","pairCount","stoppedAt" FROM "HistoricalAliasPilotControl" WHERE id='current'`)[0];
}
async function guard(tx, scope) {
    // Global gate first prevents concurrently launching two separate companies.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('mrnode:historical-alias:operator',0))::text`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'mrnode:declarations:'+scope.companyId},0))::text`;
}
async function lockSubjects(tx,scope,stop) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${scope.operatorId} FOR UPDATE`;
    // Recheck state after row locks. Company and owner FK relationships stay
    // stable through inserting the control row and its audit receipt.
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id=${scope.companyId} FOR UPDATE`;
    if(!stop) await tx.$queryRaw`SELECT id FROM "UserCompany"
        WHERE "companyId"=${scope.companyId} AND "userId"=${scope.ownerId} FOR UPDATE`;
}
const opts={isolationLevel:'ReadCommitted',timeout:20_000};
async function run(db,inspect,scope,command,{key,env=process.env,review}={}) {
    const stop=command==='stop';
    if (!['preview','activate','stop'].includes(command) || !idsValid(scope,stop) ||
        (!stop && (!Buffer.isBuffer(key) || key.length<32))) return deny('invalid-request');
    const now=Date.now(),cfg=settings(env,now,stop);
    if (!cfg) return deny('not-armed-or-invalid-window');
    let deadline=now+shortTime;
    if (command==='activate') {
        deadline=review?.expiresMs;
        if (!Number.isSafeInteger(deadline)||deadline<=now||deadline>now+shortTime ||
            typeof review?.digest!=='string'||!/^[a-f0-9]{64}$/.test(review.digest)) return deny('invalid-review');
    }
    return db.$transaction(async tx=>{
        if(command==='preview') await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SET LOCAL statement_timeout='10s'`;
        await tx.$executeRaw`SET LOCAL lock_timeout='2s'`;
        if(command!=='preview'){await guard(tx,scope);await lockSubjects(tx,scope,stop);}
        const operator=await authorize(tx,scope,cfg,stop);
        if(!operator) return deny('scope-or-role-denied');
        const existing=await currentState(tx);
        if(stop) {
            if(existing?.companyId!==scope.companyId) return deny('not-active');
            const [{pairs}]=await tx.$queryRaw`SELECT mrnode_close_historical_alias_pilot(${scope.companyId},true) AS pairs`;
            if(pairs===null) return deny('not-active');
            await record(tx,scope,'HISTORICAL_ALIAS_PILOT_STOP',pairs);
            return {ok:true,stopped:true,pairs};
        }
        if(existing) return deny('control-exists');
        const [{used}]=await tx.$queryRaw`SELECT EXISTS(SELECT 1 FROM "DeclarationAliasLedger") AS used`;
        if(used) return deny('ledger-not-empty');
        const verified=await snapshot(tx,inspect,scope,cfg,operator.sessionVersion,deadline,key);
        if(!verified) return deny('candidate-count-changed');
        if(command==='preview') return {ok:true,expiresMs:deadline,digest:verified.digest,report:verified.report};
        if(Date.now()>=deadline || Date.now()>=cfg.end || !match(review.digest,verified.digest)) return deny('preview-drift');
        await tx.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES ${Prisma.join(verified.pairs.map(p=>Prisma.sql`(${scope.companyId},${p.full.id},false,NULL)`))}`;
        await tx.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES ${Prisma.join(verified.pairs.map(p=>Prisma.sql`(${scope.companyId},${p.short.id},true,${p.full.id})`))}`;
        await tx.$executeRaw`INSERT INTO "HistoricalAliasPilotControl" ("companyId","ownerUserId","expiresAt","pairCount")
            VALUES (${scope.companyId},${scope.ownerId},${cfg.untilRaw}::timestamptz,${verified.pairs.length})`;
        await record(tx,scope,'HISTORICAL_ALIAS_PILOT_START',verified.pairs.length);
        return {ok:true,activated:true,pairs:verified.pairs.length};
    },command==='preview'?{...opts,isolationLevel:'RepeatableRead'}:opts);
}
module.exports={run};
