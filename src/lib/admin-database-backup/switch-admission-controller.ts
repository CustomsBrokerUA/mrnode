import 'server-only';
import {z} from 'zod';
import {bodyJson} from './restore-plan-transport';
import {switchIntentSchema,type SwitchAdmissionResult} from './switch-admission-transport';
import type {CatalogOwner,SwitchIntent} from './catalog-policy';
import type {BackupCommand,ProtectedCommandResult} from './protected-command';
import type {PostgresControlRegistry} from './control-registry';
const schema=z.object({intent:switchIntentSchema,password:z.string().min(1).max(72).refine(p=>Buffer.byteLength(p,'utf8')<=72)}).strict();
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
type CommandInput={command:Extract<BackupCommand,{kind:'switch'}>;password:string};
export function createSwitchAdmissionController(input:{
    trustedOrigin:string;readRegistry:Pick<PostgresControlRegistry,'read'>;
    reauthenticate<T>(request:CommandInput,dispatch:(command:BackupCommand,owner:CatalogOwner)=>Promise<T>):Promise<ProtectedCommandResult<T>>;
    admit(intent:SwitchIntent,signal:AbortSignal):Promise<SwitchAdmissionResult>;
}){
    return async(request:Request)=>{
        try{
            const site=request.headers.get('sec-fetch-site');
            if(request.method!=='POST')return deny(405);
            if(new URL(input.trustedOrigin).protocol!=='https:'||request.headers.get('origin')!==input.trustedOrigin||(site&&site!=='same-origin'))return deny(403);
            if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return deny(400);
            const raw=schema.safeParse(await bodyJson(request.body,AbortSignal.any([request.signal,AbortSignal.timeout(5000)]),2048));
            if(!raw.success||request.signal.aborted)return deny(400);
            const {intent,password}=raw.data;
            const result=await input.reauthenticate({command:{kind:'switch',...intent},password},async(command,_owner):Promise<SwitchAdmissionResult>=>{
                if(command.kind!=='switch'||request.signal.aborted)return {status:'unavailable'};
                const {kind,...exact}=command;
                const admitted=await input.admit(exact,request.signal);
                if(admitted.status!=='accepted')return admitted;
                // Success is an operation in progress, never a claim that the
                // switch has finished. If source disappears, status is unknown.
                const registry=await input.readRegistry.read();
                if(!registry?.operation||registry.operation.id!==admitted.operationId||registry.operation.state.originalId!==exact.fromId||
                    registry.operation.state.targetId!==exact.toId||registry.catalog.activeDatabaseId!==exact.fromId||request.signal.aborted)return {status:'unavailable'};
                return admitted;
            });
            if(result.status!=='submitted')return deny(result.status==='throttled'?429:result.status==='invalid-request'||result.status==='confirmation-required'?400:403);
            return Response.json({status:result.result.status},{status:result.result.status==='accepted'?202:result.result.status==='unavailable'?503:409,headers});
        }catch{return deny(503);}
    };
}
