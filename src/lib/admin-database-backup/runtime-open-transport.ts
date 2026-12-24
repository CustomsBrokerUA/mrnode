import 'server-only';
import {z} from 'zod';
import {bodyJson} from './restore-plan-transport';
import type {createRuntimeOpenCoordinator,WaitingRuntime} from './runtime-open-coordinator';
const id=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),uuid=z.string().uuid(),hex=z.string().regex(/^[a-f0-9]{64}$/);
const schema=z.object({bootstrap:z.object({installationId:uuid,operationId:uuid.nullable(),serviceId:z.string().regex(/^srv-[a-z0-9]+$/),
    instanceId:id,artifact:z.string().regex(/^[a-f0-9]{40}$|^sha256:[a-f0-9]{64}$/),token:hex,nonce:hex,databaseBinding:hex,authSecretFingerprint:hex.optional()}).strict(),
    challenge:z.object({installationId:uuid,operationId:uuid,revision:z.number().int().min(0).max(2147483647),deploymentId:z.string().regex(/^dep-[a-z0-9]+$/),databaseId:id,nonce:hex,databaseBinding:hex,authSecretFingerprint:hex.optional()}).strict()}).strict();
const paths={ready:'/internal/mrnode/runtime-open-ready',launch:'/internal/mrnode/runtime-launch',traffic:'/internal/mrnode/runtime-traffic',confirm:'/internal/mrnode/runtime-confirm'} as const;
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
export type RuntimeOpenTiming={serverMutationMs:number;clientMutationMs:number};
const defaultTiming=Object.freeze({serverMutationMs:15000,clientMutationMs:14000});
function timing(value?:RuntimeOpenTiming){
    if(!value)return defaultTiming;
    if(!Number.isSafeInteger(value.serverMutationMs)||!Number.isSafeInteger(value.clientMutationMs)||
       value.serverMutationMs<15000||value.clientMutationMs<value.serverMutationMs+1000||value.clientMutationMs>180000)
        throw new Error('Runtime open timing invalid');
    return Object.freeze({...value});
}
/** QA WAN timing allows the full chain of repeated independent observations.
 * Existing defaults stay unchanged outside the explicitly configured harness. */
export type RuntimeOpenDiagnostic=(event:{kind:keyof typeof paths;outcome:'ok'|'denied'|'aborted';elapsedMs:number})=>void;
/** Only waiting runtime with exact bound bootstrap token. No DB URL, app
 * login, public health or owner browser can produce launch authorization. */
export function createRuntimeOpenHandler(coordinator:ReturnType<typeof createRuntimeOpenCoordinator>,options?:{timing?:RuntimeOpenTiming;diagnostic?:RuntimeOpenDiagnostic}){
    const budget=timing(options?.timing);
    return async(request:Request)=>{
        try{
            const url=new URL(request.url);
            if(url.protocol!=='https:'||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return deny(404);
            const kind=(Object.keys(paths) as Array<keyof typeof paths>).find(k=>paths[k]===url.pathname);
            if(!kind)return deny(404);
            const started=Date.now(),signal=AbortSignal.any([request.signal,AbortSignal.timeout(kind==='ready'?15000:budget.serverMutationMs)]);
            const report=(outcome:'ok'|'denied'|'aborted')=>{try{options?.diagnostic?.({kind,outcome,elapsedMs:Date.now()-started});}catch{/* diagnostics never alter authorization */}};
            const raw=schema.safeParse(await bodyJson(request.body,signal,4096));
            if(!raw.success||signal.aborted)return deny(400);
            if(kind==='ready'){
                const ready=await coordinator.ready(raw.data,signal);
                report(signal.aborted?'aborted':ready?'ok':'denied');
                return signal.aborted?deny(503):Response.json({status:ready?'ready':'pending'},{headers});
            }
            if(kind==='confirm'){
                const confirmed=await coordinator.confirm(raw.data,signal);
                report(signal.aborted?'aborted':confirmed?'ok':'denied');
                return confirmed&&!signal.aborted?Response.json({status:'done'},{headers}):deny(503);
            }
            const result=await coordinator[kind](raw.data,signal);
            report(signal.aborted?'aborted':result?'ok':'denied');
            return result&&!signal.aborted?Response.json(result,{headers}):deny(503);
        }catch{return deny(503);}
    };
}
export function createRuntimeOpenClient(input:{operatorOrigin:string;fetchImpl?:typeof fetch;timing?:RuntimeOpenTiming}){
    const origin=new URL(input.operatorOrigin);
    if(origin.protocol!=='https:'||origin.origin!==input.operatorOrigin||origin.username||origin.password)throw new Error('Runtime open origin invalid');
    const fetcher=input.fetchImpl??fetch,budget=timing(input.timing);
    const permit=z.object({expiresAt:z.number().int().positive(),signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/)}).strict();
    async function call(kind:keyof typeof paths,waiting:WaitingRuntime,signal:AbortSignal){
        try{
            if(!schema.safeParse(waiting).success||signal.aborted)return null;
            const deadline=AbortSignal.any([signal,AbortSignal.timeout(kind==='ready'?14000:budget.clientMutationMs)]);
            const response=await fetcher(origin.origin+paths[kind],{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(waiting),redirect:'error',cache:'no-store',signal:deadline});
            if(response.status!==200||deadline.aborted)return null;
            const value=await bodyJson(response.body,deadline,1024);
            return deadline.aborted?null:value;
        }catch{return null;}
    }
    return {
        async ready(waiting:WaitingRuntime,signal:AbortSignal){return z.object({status:z.literal('ready')}).strict().safeParse(await call('ready',waiting,signal)).success;},
        async launch(waiting:WaitingRuntime,signal:AbortSignal){const parsed=permit.safeParse(await call('launch',waiting,signal));return parsed.success?parsed.data:null;},
        async traffic(waiting:WaitingRuntime,signal:AbortSignal){const parsed=permit.safeParse(await call('traffic',waiting,signal));return parsed.success?parsed.data:null;},
        async confirm(waiting:WaitingRuntime,signal:AbortSignal){return z.object({status:z.literal('done')}).strict().safeParse(await call('confirm',waiting,signal)).success;},
    };
}
