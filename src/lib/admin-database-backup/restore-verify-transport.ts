import 'server-only';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {validReservation,bodyJson} from './restore-plan-transport';
import type {RestoreReservation} from './restore-request';
const path='/internal/mrnode/restore-verify',tokenPattern=/^[A-Za-z0-9_-]{32,128}$/;
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
export function createRestoreVerifyOperatorHandler(input:{installationId:string;callerToken:string;verify(r:RestoreReservation,signal:AbortSignal):Promise<boolean>}){
    const installation=z.string().uuid().parse(input.installationId);
    if(!tokenPattern.test(input.callerToken))throw new Error('Restore verify transport invalid');
    const expected=Buffer.from('Bearer '+input.callerToken);
    return async(request:Request)=>{
        try{
            const url=new URL(request.url),provided=Buffer.from(request.headers.get('authorization')??'');
            if(url.protocol!=='https:'||url.pathname!==path||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return deny(404);
            if(provided.length!==expected.length||!timingSafeEqual(provided,expected))return deny(403);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(120000)]);
            const r=validReservation(await bodyJson(request.body,signal,4096));
            if(!r||r.installationId!==installation||signal.aborted)return deny(400);
            return await input.verify(r,signal)&&!signal.aborted?Response.json({status:'registered',restoreId:r.restoreId},{headers}):deny(503);
        }catch{return deny(503);}
    };
}
export function createRestoreVerifyClient(input:{operatorOrigin:string;installationId:string;callerToken:string;fetchImpl?:typeof fetch}){
    const target=new URL(input.operatorOrigin),installation=z.string().uuid().parse(input.installationId);
    if(target.protocol!=='https:'||target.origin!==input.operatorOrigin||target.username||target.password||!tokenPattern.test(input.callerToken))throw new Error('Restore verify transport invalid');
    const fetcher=input.fetchImpl??fetch;
    return async(r:RestoreReservation,cancel:AbortSignal)=>{
        try{
            if(!validReservation(r)||r.installationId!==installation)return false;
            const signal=AbortSignal.any([cancel,AbortSignal.timeout(115000)]);
            const response=await fetcher(target.origin+path,{method:'POST',headers:{Authorization:'Bearer '+input.callerToken,'Content-Type':'application/json'},body:JSON.stringify(r),cache:'no-store',redirect:'error',signal});
            if(response.status!==200||signal.aborted)return false;
            const result=z.object({status:z.literal('registered'),restoreId:z.string().uuid()}).strict().safeParse(await bodyJson(response.body,signal,512));
            return result.success&&result.data.restoreId===r.restoreId&&!signal.aborted;
        }catch{return false;}
    };
}
