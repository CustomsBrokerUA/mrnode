import 'server-only';
import {bodyJson} from './restore-plan-transport';
import {issueRuntimeBootstrap,verifyRuntimeBootstrap,type BootstrapRequest} from './runtime-bootstrap';
import type {KeyObject} from 'node:crypto';
const path='/internal/mrnode/runtime-bootstrap',headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const reject=(status:number)=>new Response(null,{status,headers});
export function createRuntimeBootstrapHandler(input:Omit<Parameters<typeof issueRuntimeBootstrap>[0],'request'>){
    return async(request:Request)=>{
        try{
            const u=new URL(request.url);
            if(u.protocol!=='https:'||u.pathname!==path||u.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return reject(404);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(15000)]);
            const raw=await bodyJson(request.body,signal,4096);
            if(!raw||signal.aborted)return reject(400);
            const result=await issueRuntimeBootstrap({...input,request:raw as BootstrapRequest});
            return result&&!signal.aborted?Response.json(result,{headers}):reject(503);
        }catch{return reject(503);}
    };
}
export function createRuntimeBootstrapClient(input:{operatorOrigin:string;operatorPublicKey:KeyObject;fetchImpl?:typeof fetch}){
    const origin=new URL(input.operatorOrigin);
    if(origin.protocol!=='https:'||origin.origin!==input.operatorOrigin||origin.username||origin.password)throw new Error('Bootstrap origin unavailable');
    const fetcher=input.fetchImpl??fetch;
    return async(request:BootstrapRequest,cancel:AbortSignal)=>{
        try{
            const signal=AbortSignal.any([cancel,AbortSignal.timeout(14000)]);
            const r=await fetcher(origin.origin+path,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',body:JSON.stringify(request),signal});
            if(r.status!==200||signal.aborted)return null;
            const raw=await bodyJson(r.body,signal,4096);
            return raw&&!signal.aborted&&verifyRuntimeBootstrap({result:raw as NonNullable<Awaited<ReturnType<typeof issueRuntimeBootstrap>>>,
                request,operatorPublicKey:input.operatorPublicKey})?raw as NonNullable<Awaited<ReturnType<typeof issueRuntimeBootstrap>>>:null;
        }catch{return null;}
    };
}
