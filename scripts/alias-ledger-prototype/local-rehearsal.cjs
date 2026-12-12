// Test-only activation and rollback rehearsal. No CLI, production flag or route.
const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { Prisma } = require('@prisma/client');
const { inspectInTransaction, options } = require('../dry-run-declaration-aliases.cjs');

function checkedScope(input, key) {
    if (process.env.NODE_ENV !== 'test' || process.env.MRNODE_LOCAL_ALIAS_MUTATION_GUARD !== '1' ||
        !Buffer.isBuffer(key) || key.length < 32) throw new Error('isolated fixture only');
    const scope = options({'company-id':input?.companyId,'max-pairs':String(input?.max ?? 32)});
    if (scope.max > 32) throw new Error('one-company pilot limited to 32 reviewed pairs');
    return scope;
}
const sort = (a,b) => a < b ? -1 : a > b ? 1 : 0;
const seal = (key, tag, data) => createHmac('sha256',key).update(JSON.stringify([tag,data])).digest('hex');
const matches = (a,b) => typeof a==='string' && /^[0-9a-f]{64}$/.test(a) &&
    timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const fingerprint = row => [
    row.id,row.guid,row.mrn,row.date,row.recordVersion,row.registeredDate,row.status,row.type,row.completion,
    row.customsValue,row.invoiceValueUah,row.hasComments,row.hasHsCodes,row.hasSummary,row.busy,
    createHash('sha256').update(row.raw).digest('hex'),
]; // Explicit ordered projection; never printed or returned.
const txOptions={isolationLevel:'ReadCommitted',timeout:20_000};

async function companyLock(tx, scope) {
    await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`;
    await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
    // Same transaction lock as archive delete/sync/restore.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'mrnode:declarations:'+scope.companyId},0))::text`;
}

async function snapshot(tx, inspect, scope, key) {
    const pairs=[], report=await inspectInTransaction(tx,inspect,{...scope,max:80},p=>pairs.push(p));
    if (report.incomplete || !pairs.length || pairs.length>scope.max) {
        return {eligible:pairs.length,blocked:true};
    }
    pairs.sort((a,b)=>sort(a.short.id,b.short.id));
    return {report,pairs,proof:seal(key,'alias-preview-v1',[scope,pairs.map(p=>[fingerprint(p.short),fingerprint(p.full)]),report])};
}
const receipt = (key, scope, entries) => seal(key,'alias-active-v1',[scope,entries.map(p=>[p.from,p.to])]);
const ledgerRead = (tx, scope) => tx.$queryRaw`SELECT "declarationId" AS "from","canonicalId" AS "to"
    FROM "DeclarationAliasLedger" WHERE "companyId"=${scope.companyId} AND "isAlias"
    ORDER BY "declarationId" COLLATE "C"`;

async function preview(db,inspect,input,key) {
    const scope=checkedScope(input,key);
    return db.$transaction(async tx=>{
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        await tx.$executeRaw`SET LOCAL statement_timeout = '10s'`;
        const result=await snapshot(tx,inspect,scope,key);
        if(result.blocked) return result;
        return {eligible:result.pairs.length,proof:result.proof,report:result.report};
    },{...txOptions,isolationLevel:'RepeatableRead'});
}
async function apply(db,inspect,input,key,approved) {
    const scope=checkedScope(input,key);
    return db.$transaction(async tx=>{
        await companyLock(tx,scope);
        const [{used}]=await tx.$queryRaw`SELECT EXISTS(SELECT 1 FROM "DeclarationAliasLedger"
            WHERE "companyId"=${scope.companyId}) AS used`;
        if(used) return {ok:false,reason:'already-active'};
        const current=await snapshot(tx,inspect,scope,key);
        if(current.blocked || !matches(approved,current.proof)) return {ok:false,reason:'preview-drift'};
        await tx.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES ${Prisma.join(current.pairs.map(p=>Prisma.sql`(${scope.companyId},${p.full.id},false,NULL)`))}`;
        await tx.$executeRaw`INSERT INTO "DeclarationAliasLedger" ("companyId","declarationId","isAlias","canonicalId")
            VALUES ${Prisma.join(current.pairs.map(p=>Prisma.sql`(${scope.companyId},${p.short.id},true,${p.full.id})`))}`;
        const entries=await ledgerRead(tx,scope);
        return {ok:true,linked:entries.length,receipt:receipt(key,scope,entries)};
    },txOptions);
}
async function undo(db,input,key,approved) {
    const scope=checkedScope(input,key);
    return db.$transaction(async tx=>{
        await companyLock(tx,scope);
        const entries=await ledgerRead(tx,scope);
        const [{total}]=await tx.$queryRaw`SELECT count(*)::int AS total FROM "DeclarationAliasLedger" WHERE "companyId"=${scope.companyId}`;
        if(!entries.length || total!==entries.length*2 || !matches(approved,receipt(key,scope,entries))) {
            return {ok:false,reason:'receipt-drift'};
        }
        await tx.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId"=${scope.companyId} AND "isAlias"`;
        await tx.$executeRaw`DELETE FROM "DeclarationAliasLedger" WHERE "companyId"=${scope.companyId} AND NOT "isAlias"`;
        return {ok:true,unlinked:entries.length};
    },txOptions);
}
module.exports={preview,apply,undo};
