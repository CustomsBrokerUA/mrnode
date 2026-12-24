import {PrismaClient} from '@prisma/client';
import {expect,it} from 'vitest';
const enabled=process.env.MRNODE_LOCAL_RUNTIME_FENCE_FIXTURE==='1';
function fixture(host:string,params:string){
    return new PrismaClient({datasources:{db:{url:'postgresql://qaprovision:fixture-local-only@'+host+
        ':38534/postgres?connection_limit=1&connect_timeout=2&'+params}}});
}
it.runIf(enabled)('Prisma runtime strict TLS requires trusted CA and the exact certificate hostname',async()=>{
    const ca=process.env.MRNODE_TLS_FIXTURE_CA;
    if(!ca)throw Error('Isolated CA not configured');
    const strict='sslmode=require&sslaccept=strict';
    const trusted=fixture('localhost',strict+'&sslcert='+encodeURIComponent(ca));
    const wrongHost=fixture('127.0.0.1',strict+'&sslcert='+encodeURIComponent(ca));
    const noCa=fixture('localhost',strict);
    try{
        expect(await trusted.$queryRaw`SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()`).toEqual([{ssl:true}]);
        await expect(wrongHost.$queryRaw`SELECT 1`).rejects.toThrow();
        await expect(noCa.$queryRaw`SELECT 1`).rejects.toThrow();
    }finally{await Promise.allSettled([trusted,wrongHost,noCa].map(c=>c.$disconnect()));}
},10000);
