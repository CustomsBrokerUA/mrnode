import 'server-only';
import {createHash,createPublicKey} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {parseRuntimePrepareConfig} from './runtime-download-config';
import {PostgresRestoreRequests} from './restore-request';
import {createRestorePlanClient} from './restore-plan-transport';
import {createRestorePrepareController} from './restore-prepare-controller';
import {PostgresBackupAttemptWindow} from './reauth-window';
let configured:{fingerprint:string;handle:ReturnType<typeof createRestorePrepareController>}|undefined;
async function handler(currentOwner:typeof import('./owner-access').currentDatabaseBackupOwner){
    const {submitProtectedBackupCommand}=await import('./backup-reauth');
    const config=parseRuntimePrepareConfig(process.env);
    if(!config)return null;
    const fingerprint=createHash('sha256').update(JSON.stringify(config)).digest('hex');
    if(configured)return configured.fingerprint===fingerprint?configured.handle:null;
    const requests=new PrismaClient({datasources:{db:{url:config.requestUrl}}});
    const auth=new PrismaClient({datasources:{db:{url:config.limiterUrl}}});
    const registry=new PostgresRestoreRequests(requests,config.installationId);
    const limiter=new PostgresBackupAttemptWindow(auth,config.installationId);
    const requestPlan=createRestorePlanClient({installationId:config.installationId,operatorOrigin:config.planOrigin,callerToken:config.planToken,
        trustedOperator:createPublicKey(config.operatorPublicKey),trustedArchiveSigner:createPublicKey(config.archivePublicKey)});
    configured={fingerprint,handle:createRestorePrepareController({enabled:true,trustedOrigin:config.trustedOrigin,registry,requestPlan,currentOwner,
        reauthenticate:(request,dispatch)=>submitProtectedBackupCommand(request,limiter,dispatch)})};
    return configured.handle;
}
const denied=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handleRuntimeRestorePrepare(request:Request){
    if(process.env.MRNODE_DATABASE_BACKUP_RESTORE_PREPARE_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED!=='1'||
        process.env.MRNODE_DATABASE_BACKUP_UI_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED!=='1')return denied(404);
    try{
        const {currentDatabaseBackupOwner}=await import('./owner-access');
        if(!await currentDatabaseBackupOwner())return denied(403);
        const run=await handler(currentDatabaseBackupOwner);
        return run?await run(request):denied(503);
    }catch{return denied(503);}
}
