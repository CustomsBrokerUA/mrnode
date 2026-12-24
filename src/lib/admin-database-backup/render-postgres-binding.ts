import 'server-only';
import type { ObservedBackupTarget, ProvisionedBackupTarget } from './target-binding';

type Destination=ProvisionedBackupTarget['destination'];
const api='https://api.render.com/v1';
const resourceId=/^dpg-[a-z0-9]+(?:-[a-z0-9]+)?$/;
const scopeId=/^[a-z][a-z0-9-]{2,127}$/;
function object(value:unknown):Record<string,unknown>|null{
    return value && typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}
function directDestination(value:unknown):Destination|null{
    try{
        if(typeof value!=='string'||value.length>8192)return null;
        const url=new URL(value),database=decodeURIComponent(url.pathname.slice(1));
        if(!['postgres:','postgresql:'].includes(url.protocol)||!url.hostname||!url.username||!url.password||
            url.hash||!database||database.includes('/')||database.includes('\0')||
            [...url.searchParams.keys()].some(k=>k!=='sslmode'||url.searchParams.getAll(k).length!==1))return null;
        const port=Number(url.port||5432);
        if(!Number.isSafeInteger(port)||port<1||port>65535)return null;
        return {host:url.hostname,port,database};
    }catch{return null;}
}
function same(a:Destination,b:Destination){return a.host===b.host&&a.port===b.port&&a.database===b.database;}

/** Independent provider operator ONLY, not the application runtime.
 * Render connection-info includes provider login/passwords. Do not return or
 * log that response, and do not grant this key to the app or browser. The
 * operator gets an exact pre-provisioned resource/endpoint/owner/environment.
 * Initial support is direct endpoint of the provider-created default DB.
 * For extra logical DBs, require separately provisioned physical evidence
 * instead of following an arbitrary database name in a request. */
export function createRenderPostgresBindingObserver(input:{
    expected:ProvisionedBackupTarget;
    workspaceId:string;
    environmentId:string;
    endpoint:'external'|'internal';
    operatorToken:string;
    fetchImpl?:typeof fetch;
}){
    const {workspaceId,environmentId,endpoint,operatorToken}=input;
    const expected=Object.freeze({...input.expected,destination:Object.freeze({...input.expected.destination})});
    if(!resourceId.test(expected.providerResource)||!scopeId.test(workspaceId)||!scopeId.test(environmentId)||
        !['external','internal'].includes(endpoint)||operatorToken.length<17||/\s/.test(operatorToken))throw new Error('Postgres proof configuration invalid');
    const fetcher=input.fetchImpl??fetch;
    async function retrieve(suffix:string,signal:AbortSignal){
        const res=await fetcher(api+'/postgres/'+expected.providerResource+suffix,{
            method:'GET',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+operatorToken,Accept:'application/json'},
            signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),
        });
        if(res.status!==200||!res.body)return null;
        const reader=res.body.getReader(),chunks:Uint8Array[]=[];
        let total=0;
        try{
            for(;;){const n=await reader.read();if(n.done)break;total+=n.value.byteLength;
                if(total>65536){await reader.cancel();return null;}chunks.push(n.value);}
            return object(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));
        }finally{reader.releaseLock();}
    }
    return async (signal:AbortSignal):Promise<ObservedBackupTarget|null>=>{
        try{
            if(signal.aborted)return null;
            const metadata=await retrieve('',signal);
            if(!metadata||metadata.id!==expected.providerResource||metadata.environmentId!==environmentId||
                object(metadata.owner)?.id!==workspaceId||metadata.role!=='primary'||metadata.status!=='available'||
                metadata.suspended!=='not_suspended'||metadata.databaseName!==expected.destination.database||
                metadata.primaryPostgresID)return null;
            const connections=await retrieve('/connection-info',signal);
            if(!connections||signal.aborted)return null;
            const direct=directDestination(connections[endpoint+'ConnectionString']);
            if(!direct||!same(direct,expected.destination))return null;
            // Connection strings with pool endpoints must never be the source
            // of a physical-resource assertion. Reject an indistinguishable
            // advertised pool, even if a caller labeled it direct.
            const poolValue=connections[endpoint+'ConnectionPoolString'];
            const pool=directDestination(poolValue);
            if((poolValue!==undefined&&poolValue!==null&&poolValue!==''&&!pool)||
                (pool&&pool.host===direct.host&&pool.port===direct.port))return null;
            // No provider credential, full URL, metadata or body exits here.
            return {binding:'exclusive-direct',providerResource:expected.providerResource,destination:direct};
        }catch{return null;}
    };
}
