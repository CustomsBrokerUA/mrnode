import 'server-only';
import {timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {bodyJson} from './restore-plan-transport';
import type {PostgresControlRegistry} from './control-registry';
const id=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),rev=z.number().int().min(0).max(2147483647),path='/internal/mrnode/database-management';
const tokenPattern=/^[A-Za-z0-9_-]{32,128}$/;
export const managementCommand=z.discriminatedUnion('kind',[
    z.object({kind:z.literal('make-active-permanent'),activeDatabaseId:id,activeRevision:rev,retiredDatabaseId:id,retiredRevision:rev,catalogRevision:rev,confirmation:id}).strict(),
    z.object({kind:z.literal('delete'),databaseId:id,databaseRevision:rev,catalogRevision:rev,confirmation:id}).strict(),
]);
export type ManagementCommand=z.infer<typeof managementCommand>;
export type ManagementResult={status:'promoted'|'deletion-started'|'needs-recovery-point'|'stale'|'protected'|'unavailable'};
const envelope=z.object({installationId:z.string().uuid(),actorId:id,command:managementCommand}).strict();
const resultSchema=z.object({status:z.enum(['promoted','deletion-started','needs-recovery-point','stale','protected','unavailable'])}).strict();
const headers={'Cache-Control':'no-store','Content-Type':'application/json','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
const confirmed=(c:ManagementCommand)=>c.kind==='delete'?c.confirmation===c.databaseId:c.confirmation===c.retiredDatabaseId&&c.activeDatabaseId!==c.retiredDatabaseId;
export function createDatabaseManagementOperatorHandler(input:{installationId:string;ownerId:string;callerToken:string;
    registry:Pick<PostgresControlRegistry,'makeActivePermanentWithAuthority'|'admitDeletion'>}){
    const installation=z.string().uuid().parse(input.installationId),owner=id.parse(input.ownerId);
    if(!tokenPattern.test(input.callerToken))throw new Error('Management transport invalid');
    const expected=Buffer.from('Bearer '+input.callerToken);
    return async(request:Request)=>{
        try{
            const url=new URL(request.url),provided=Buffer.from(request.headers.get('authorization')??'');
            if(url.protocol!=='https:'||url.pathname!==path||url.search||request.method!=='POST'||request.headers.get('content-type')!=='application/json')return deny(404);
            if(provided.length!==expected.length||!timingSafeEqual(provided,expected))return deny(403);
            const signal=AbortSignal.any([request.signal,AbortSignal.timeout(15000)]);
            const raw=envelope.safeParse(await bodyJson(request.body,signal,2048));
            if(!raw.success||raw.data.installationId!==installation||raw.data.actorId!==owner||!confirmed(raw.data.command)||signal.aborted)return deny(400);
            let result:ManagementResult;
            if(raw.data.command.kind==='make-active-permanent'){
                const {kind,...promotion}=raw.data.command;
                const decided=await input.registry.makeActivePermanentWithAuthority({intent:promotion,actorAccountId:owner,authorizedOwner:true,reauthenticated:true});
                result={status:decided.decision==='ready'?'promoted':decided.decision==='needs-recovery-point'||decided.decision==='stale'||decided.decision==='protected'?decided.decision:'unavailable'};
            }else{
                const {kind,...deletion}=raw.data.command;
                const admitted=await input.registry.admitDeletion({intent:deletion,actorId:owner,authorizedOwner:true,reauthenticated:true});
                result={status:admitted.decision==='allowed'?'deletion-started':admitted.decision==='stale'?'stale':admitted.decision==='protected'||admitted.decision==='active'?'protected':'unavailable'};
            }
            return signal.aborted?deny(503):Response.json(result,{headers});
        }catch{return deny(503);}
    };
}
export function createDatabaseManagementClient(input:{installationId:string;operatorOrigin:string;callerToken:string;fetchImpl?:typeof fetch}){
    const installation=z.string().uuid().parse(input.installationId),target=new URL(input.operatorOrigin);
    if(target.protocol!=='https:'||target.origin!==input.operatorOrigin||!tokenPattern.test(input.callerToken))throw new Error('Management transport invalid');
    const fetcher=input.fetchImpl??fetch;
    return async(actorId:string,command:ManagementCommand,cancel:AbortSignal):Promise<ManagementResult>=>{
        try{
            if(!id.safeParse(actorId).success||!managementCommand.safeParse(command).success||!confirmed(command))return {status:'unavailable'};
            const signal=AbortSignal.any([cancel,AbortSignal.timeout(14000)]);
            const response=await fetcher(target.origin+path,{method:'POST',cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+input.callerToken,'Content-Type':'application/json'},
                body:JSON.stringify({installationId:installation,actorId,command}),signal});
            if(response.status!==200||signal.aborted)return {status:'unavailable'};
            const result=resultSchema.safeParse(await bodyJson(response.body,signal,512));
            return result.success&&!signal.aborted?result.data:{status:'unavailable'};
        }catch{return {status:'unavailable'};}
    };
}
