import 'server-only';
import {parseNeonRecoveryResource} from './provider-resource-id.mjs';
import type { ObservedBackupTarget, ProvisionedBackupTarget } from './target-binding';

const api='https://console.neon.tech/api/v2';
const resourceSegment=/^[a-z][a-z0-9-]{2,63}$/;
const databaseName=/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/;
const neonPublicProxy=/^(?:[a-z0-9-]+\.)?[a-z0-9-]+\.aws\.neon\.tech$/;

type NeonIdentity={
    projectId:string;
    branchId:string;
    endpointId:string;
    databaseId:number;
};

/** Pin the entire provider identity. A project or a branch alone is not a
 * binding, and a copied SQL system_identifier is never an API substitute. */
export function neonPostgresResourceId(input:NeonIdentity):string{
    const {projectId,branchId,endpointId,databaseId}=input;
    if(!resourceSegment.test(projectId)||!resourceSegment.test(branchId)||!branchId.startsWith('br-')||
        !resourceSegment.test(endpointId)||!endpointId.startsWith('ep-')||
        !Number.isSafeInteger(databaseId)||databaseId<1)throw new Error('Neon proof configuration invalid');
    const id=`neon:${projectId}:${branchId}:${endpointId}:${databaseId}`;
    if(!parseNeonRecoveryResource(id))throw new Error('Neon proof configuration invalid');
    return id;
}

function object(value:unknown):Record<string,unknown>|null{
    return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
}

/** Independent operator only. A project-scoped API key never enters MRNode
 * runtime or the browser. This is intentionally limited to a preprovisioned,
 * root/default branch, one direct read_write compute and an exact database.
 * An active status is necessary, not sufficient: also require the independent
 * live cluster/role observations and the operation lease in the caller.
 * An idle/disabled/ambiguous endpoint produces no binding, no automatic start
 * and no provider mutation. */
export function createNeonPostgresBindingObserver(input:{
    expected:ProvisionedBackupTarget;
    orgId:string;
    regionId:string;
    databaseOwner:string;
    identity:NeonIdentity;
    operatorToken:string;
    fetchImpl?:typeof fetch;
}){
    const {orgId,regionId,databaseOwner,operatorToken}=input;
    const ids=Object.freeze({...input.identity});
    const expected=Object.freeze({...input.expected,destination:Object.freeze({...input.expected.destination})});
    const {projectId,branchId,endpointId,databaseId}=ids;
    const {host,port,database}=expected.destination;
    const resource=neonPostgresResourceId(ids);
    const hostPrefix=endpointId+'.';
    const proxy=host.startsWith(hostPrefix)?host.slice(hostPrefix.length):'';
    if(!resourceSegment.test(orgId)||!orgId.startsWith('org-')||
        !resourceSegment.test(regionId)||!regionId.startsWith('aws-')||
        expected.providerResource!==resource||port!==5432||!databaseName.test(database)||!databaseName.test(databaseOwner)||
        !neonPublicProxy.test(proxy)||(!proxy.endsWith('.'+regionId.slice(4)+'.aws.neon.tech')&&
        proxy!==regionId.slice(4)+'.aws.neon.tech')||operatorToken.length<17||/\s/.test(operatorToken)){
        throw new Error('Neon proof configuration invalid');
    }
    const fetcher=input.fetchImpl??fetch;
    const path=api+'/projects/'+projectId;
    async function retrieve(suffix:string,field:string,signal:AbortSignal){
        // No connection-URI/password endpoint, even with a project-scoped key.
        const res=await fetcher(path+suffix,{
            method:'GET',redirect:'error',cache:'no-store',
            headers:{Authorization:'Bearer '+operatorToken,Accept:'application/json'},
            signal:AbortSignal.any([signal,AbortSignal.timeout(5000)]),
        });
        if(res.status!==200||!res.body||res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return null;
        const reader=res.body.getReader(),chunks:Uint8Array[]=[];
        let total=0;
        try{
            for(;;){
                const n=await reader.read();if(n.done)break;total+=n.value.byteLength;
                if(total>65536){await reader.cancel();return null;}chunks.push(n.value);
            }
            return object(object(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))))?.[field]);
        }finally{reader.releaseLock();}
    }
    const validBranch=(b:Record<string,unknown>|null)=>!!b&&b.id===branchId&&b.project_id===projectId&&
        (b.parent_id===undefined||b.parent_id===null)&&b.current_state==='ready'&&
        (b.pending_state===undefined||b.pending_state===null)&&b.default===true&&b.primary===true;
    const validEndpoint=(e:Record<string,unknown>|null)=>!!e&&e.id===endpointId&&e.project_id===projectId&&
        e.branch_id===branchId&&e.type==='read_write'&&e.current_state==='active'&&
        (e.pending_state===undefined||e.pending_state===null)&&e.disabled===false&&e.pooler_enabled===false&&
        e.host===host&&e.proxy_host===proxy;
    const validProject=(p:Record<string,unknown>|null)=>!!p&&p.id===projectId&&p.org_id===orgId&&p.region_id===regionId;
    const validDatabase=(db:Record<string,unknown>|null)=>!!db&&db.id===databaseId&&db.name===database&&
        db.branch_id===branchId&&db.owner_name===databaseOwner;
    return async (signal:AbortSignal):Promise<ObservedBackupTarget|null>=>{
        try{
            if(signal.aborted)return null;
            const project=await retrieve('','project',signal);
            if(!validProject(project)||signal.aborted)return null;
            const branchPath='/branches/'+branchId,endpointPath='/endpoints/'+endpointId;
            const databasePath=branchPath+'/databases/'+encodeURIComponent(database);
            const [branch,endpoint,db]=await Promise.all([
                retrieve(branchPath,'branch',signal),retrieve(endpointPath,'endpoint',signal),
                retrieve(databasePath,'database',signal),
            ]);
            if(signal.aborted||!validBranch(branch)||!validEndpoint(endpoint)||!validDatabase(db))return null;
            // Repeat the routing metadata after observing the specific DB. A
            // changed/unready route must never inherit a proof from the first read.
            const [laterProject,laterBranch,laterEndpoint,laterDb]=await Promise.all([
                retrieve('','project',signal),retrieve(branchPath,'branch',signal),retrieve(endpointPath,'endpoint',signal),
                retrieve(databasePath,'database',signal),
            ]);
            if(signal.aborted||!validProject(laterProject)||!validBranch(laterBranch)||!validEndpoint(laterEndpoint)||!validDatabase(laterDb))return null;
            return {binding:'exclusive-direct',providerResource:resource,destination:{host,port,database}};
        }catch{return null;}
    };
}
