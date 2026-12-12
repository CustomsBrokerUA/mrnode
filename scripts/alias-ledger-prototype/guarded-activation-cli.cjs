const { parseArgs }=require('node:util');
const { PrismaClient }=require('@prisma/client');
const { run }=require('./guarded-activation.cjs');

async function main() {
    const {values}=parseArgs({strict:true,allowPositionals:false,options:{
        action:{type:'string'},'company-id':{type:'string'},'owner-id':{type:'string'},
        'operator-id':{type:'string'},'expected-pairs':{type:'string'},
        'review-expires-ms':{type:'string'},
    }});
    if(!['preview','activate','stop'].includes(values.action)) throw Error('action');
    const text=process.env.MRNODE_HISTORICAL_ALIAS_OPERATOR_SECRET;
    const key=typeof text==='string'&&/^[0-9a-f]{64}$/i.test(text)?Buffer.from(text,'hex'):undefined;
    if(values.action!=='stop' && !key) throw Error('key');
    const inspect=values.action==='stop'?undefined:require(process.env.MRNODE_COMPLETION_PARSER).inspectStoredCompletion;
    const db=new PrismaClient({log:[]});
    try {
        const r=await run(db,inspect,{
            companyId:values['company-id'],ownerId:values['owner-id'],
            operatorId:values['operator-id'],expectedPairs:Number(values['expected-pairs']),
        },values.action,{key,review:{expiresMs:Number(values['review-expires-ms']),digest:process.env.MRNODE_HISTORICAL_ALIAS_REVIEW_DIGEST}});
        console.log(JSON.stringify(r));
        if(!r.ok) process.exitCode=1;
    } finally { await db.$disconnect(); }
}
main().catch(()=>{console.error('Historical copy operation stopped. No completion confirmed. Check the scoped audit log before retrying.');process.exitCode=1;});
