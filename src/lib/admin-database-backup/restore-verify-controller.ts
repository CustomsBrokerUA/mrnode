import 'server-only';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import type {BackupCommand,ProtectedCommandResult} from './protected-command';
import type {PostgresRestoreRequests,RestoreReservation} from './restore-request';
import type {PostgresControlRegistry} from './control-registry';
import {bodyJson} from './restore-plan-transport';
const schema=z.object({catalogRevision:z.number().int().min(0).max(2147483647),password:z.string().min(1).max(72).refine(p=>Buffer.byteLength(p,'utf8')<=72)}).strict();
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const deny=(status:number)=>new Response(null,{status,headers});
type CommandInput={command:Extract<BackupCommand,{kind:'verify-restored'}>;password:string};
export function createRestoreVerifyController(input:{
    trustedOrigin:string;registry:Pick<PostgresRestoreRequests,'pendingVerification'>;readRegistry:Pick<PostgresControlRegistry,'read'>;
    reauthenticate<T>(request:CommandInput,dispatch:(command:BackupCommand,owner:CatalogOwner)=>Promise<T>):Promise<ProtectedCommandResult<T>>;
    currentOwner():Promise<CatalogOwner|null>;
    verify(reservation:RestoreReservation,signal:AbortSignal):Promise<boolean>;
}){
    return async(request:Request)=>{
        try{
            const site=request.headers.get('sec-fetch-site');
            if(request.method!=='POST')return deny(405);
            if(new URL(input.trustedOrigin).protocol!=='https:'||request.headers.get('origin')!==input.trustedOrigin||(site&&site!=='same-origin'))return deny(403);
            if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return deny(400);
            const parsed=schema.safeParse(await bodyJson(request.body,AbortSignal.any([request.signal,AbortSignal.timeout(5000)]),2048));
            if(!parsed.success||request.signal.aborted)return deny(400);
            const {catalogRevision,password}=parsed.data;
            const result=await input.reauthenticate({command:{kind:'verify-restored',catalogRevision},password},async(command,owner)=>{
                if(command.kind!=='verify-restored'||request.signal.aborted)return false;
                const reservation=await input.registry.pendingVerification({owner,catalogRevision:command.catalogRevision});
                if(!reservation||request.signal.aborted||!await input.verify(reservation,request.signal))return false;
                const latest=await input.currentOwner(),registry=await input.readRegistry.read();
                if(!latest||latest.id!==owner.id||latest.email!==owner.email||latest.sessionVersion!==owner.sessionVersion||request.signal.aborted)return false;
                return !!registry&&!registry.operation&&registry.revision===reservation.catalogRevision+1&&
                    registry.catalog.activeDatabaseId===reservation.sourceEntryId&&registry.catalog.entries.some(e=>e.id===reservation.targetEntryId&&e.managed&&e.state==='restored');
            });
            if(result.status!=='submitted')return deny(result.status==='throttled'?429:result.status==='invalid-request'?400:403);
            if(!result.result)return deny(503);
            return Response.json({status:'registered'},{headers});
        }catch{return deny(503);}
    };
}
