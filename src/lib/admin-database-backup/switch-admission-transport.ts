import 'server-only';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {bodyJson} from './restore-plan-transport';
import type {SwitchIntent} from './catalog-policy';
const path='/internal/mrnode/switch-admit',tokenPattern=/^[A-Za-z0-9_-]{32,128}$/;
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),revision=z.number().int().min(0).max(2147483647);
export const switchIntentSchema=z.object({fromId:id,toId:id,toRevision:revision,catalogRevision:revision,confirmation:id}).strict();
const envelope=z.object({installationId:z.string().uuid(),intent:switchIntentSchema}).strict();
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
export type SwitchAdmissionResult={status:'accepted';operationId:string}|{status:'needs-recovery-point'|'needs-verified-restore'|'unavailable'|'stale'};
/** Operator owns deployment enablement and evidence. No provider details,
 * worker count or recovery assertions are accepted from the web application. */
export function createSwitchAdmissionOperatorHandler(input:{installationId:string;callerToken:string;
    admit(intent:SwitchIntent,signal:AbortSignal):Promise<SwitchAdmissionResult>}){
    const installation=z.string().uuid().parse(input.installationId);
    if(!tokenPattern.test(input.callerToken))throw new Error('Switch admission transport invalid');
    const expected=Buffer.from('Bearer '+input.callerToken);
    return async(request:Request)=>{
        try{
            const url=new URL(request.url),provided=Buffer.from(request.headers.get('authorization')??'');
            if(url.protocol!=='https:'||url.pathname!==path||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return deny(404);
            if(provided.length!==expected.length||!timingSafeEqual(provided,expected))return deny(403);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(15000)]);
            const raw=envelope.safeParse(await bodyJson(request.body,signal,2048));
            if(!raw.success||raw.data.installationId!==installation||signal.aborted||raw.data.intent.confirmation!==raw.data.intent.toId||raw.data.intent.fromId===raw.data.intent.toId)return deny(400);
            const result=await input.admit(raw.data.intent,signal);
            return signal.aborted?deny(503):Response.json(result,{headers});
        }catch{return deny(503);}
    };
}
export function createSwitchAdmissionClient(input:{installationId:string;operatorOrigin:string;callerToken:string;fetchImpl?:typeof fetch}){
    const installation=z.string().uuid().parse(input.installationId),target=new URL(input.operatorOrigin);
    if(target.protocol!=='https:'||target.origin!==input.operatorOrigin||target.username||target.password||!tokenPattern.test(input.callerToken))throw new Error('Switch admission transport invalid');
    const fetcher=input.fetchImpl??fetch;
    const resultSchema=z.discriminatedUnion('status',[
        z.object({status:z.literal('accepted'),operationId:z.string().uuid()}).strict(),
        z.object({status:z.enum(['needs-recovery-point','needs-verified-restore','unavailable','stale'])}).strict(),
    ]);
    return async(intent:SwitchIntent,cancel:AbortSignal):Promise<SwitchAdmissionResult>=>{
        try{
            const parsed=switchIntentSchema.safeParse(intent);
            if(!parsed.success||parsed.data.confirmation!==parsed.data.toId||parsed.data.fromId===parsed.data.toId)return {status:'unavailable'};
            const signal=AbortSignal.any([cancel,AbortSignal.timeout(14000)]);
            const r=await fetcher(target.origin+path,{method:'POST',cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+input.callerToken,'Content-Type':'application/json'},
                body:JSON.stringify({installationId:installation,intent:parsed.data}),signal});
            if(r.status!==200||signal.aborted)return {status:'unavailable'};
            const data=resultSchema.safeParse(await bodyJson(r.body,signal,1024));
            return data.success&&!signal.aborted?data.data:{status:'unavailable'};
        }catch{return {status:'unavailable'};}
    };
}
