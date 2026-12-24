import 'server-only';
import {z} from 'zod';
import {bodyJson} from './restore-plan-transport';
import {managementCommand,type ManagementCommand,type ManagementResult} from './database-management-transport';
import type {BackupCommand,ProtectedCommandResult} from './protected-command';
import type {CatalogOwner} from './catalog-policy';
import type {PostgresControlRegistry} from './control-registry';
const schema=z.object({command:managementCommand,password:z.string().min(1).max(72).refine(p=>Buffer.byteLength(p,'utf8')<=72)}).strict();
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
export function createDatabaseManagementController(input:{
    trustedOrigin:string;readRegistry:Pick<PostgresControlRegistry,'read'>;
    reauthenticate<T>(request:{command:ManagementCommand;password:string},dispatch:(command:BackupCommand,owner:CatalogOwner)=>Promise<T>):Promise<ProtectedCommandResult<T>>;
    manage(actorId:string,command:ManagementCommand,signal:AbortSignal):Promise<ManagementResult>;
}){
    return async(request:Request)=>{
        try{
            const site=request.headers.get('sec-fetch-site');
            if(request.method!=='POST')return deny(405);
            if(new URL(input.trustedOrigin).protocol!=='https:'||request.headers.get('origin')!==input.trustedOrigin||(site&&site!=='same-origin'))return deny(403);
            if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return deny(400);
            const parsed=schema.safeParse(await bodyJson(request.body,AbortSignal.any([request.signal,AbortSignal.timeout(5000)]),2048));
            if(!parsed.success||request.signal.aborted)return deny(400);
            const result=await input.reauthenticate(parsed.data,async(command,owner):Promise<ManagementResult>=>{
                if((command.kind!=='delete'&&command.kind!=='make-active-permanent')||request.signal.aborted)return {status:'unavailable'};
                const r=await input.manage(owner.id,command,request.signal);
                if(r.status!=='promoted'&&r.status!=='deletion-started')return r;
                const registry=await input.readRegistry.read(),catalog=registry?.catalog;
                if(!registry||registry.operation||!catalog||registry.revision!==command.catalogRevision+1||request.signal.aborted)return {status:'unavailable'};
                if(command.kind==='make-active-permanent'&&r.status==='promoted'&&catalog.activeDatabaseId===command.activeDatabaseId&&
                    catalog.entries.some(e=>e.id===command.retiredDatabaseId&&e.state==='retired'&&!e.retentionHold))return r;
                if(command.kind==='delete'&&r.status==='deletion-started'&&catalog.activeDatabaseId!==command.databaseId&&
                    catalog.entries.some(e=>e.id===command.databaseId&&e.state==='deleting'&&!e.retentionHold))return r;
                return {status:'unavailable'};
            });
            if(result.status!=='submitted')return deny(result.status==='throttled'?429:result.status==='invalid-request'||result.status==='confirmation-required'?400:403);
            return Response.json(result.result,{status:result.result.status==='promoted'?200:result.result.status==='deletion-started'?202:result.result.status==='unavailable'?503:409,headers});
        }catch{return deny(503);}
    };
}
