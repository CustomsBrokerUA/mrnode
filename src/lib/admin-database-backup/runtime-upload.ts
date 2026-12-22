import 'server-only';
import {PrismaClient} from '@prisma/client';
import {createHash} from 'node:crypto';
import {parseRuntimeUploadConfig} from './runtime-download-config';
import {createRestoreUploadAuthorizationController,createRestoreUploadController} from './restore-upload-controller';
import {PostgresRestoreUploadTickets} from './restore-upload-ticket';
import {createRestoreStageClient} from './restore-stage-transport';
import {PostgresBackupAttemptWindow} from './reauth-window';

type Handlers={authorize:ReturnType<typeof createRestoreUploadAuthorizationController>;stage:ReturnType<typeof createRestoreUploadController>};
let runtime:{fingerprint:string;handlers:Handlers}|undefined;
async function handlers(currentOwner:typeof import('./owner-access').currentDatabaseBackupOwner){
    const {submitProtectedBackupCommand}=await import('./backup-reauth');
    const config=parseRuntimeUploadConfig(process.env);
    if(!config)return null;
    const fingerprint=createHash('sha256').update(JSON.stringify(config)).digest('hex');
    if(runtime)return runtime.fingerprint===fingerprint?runtime.handlers:null;
    const upload=new PrismaClient({datasources:{db:{url:config.uploadUrl}}});
    const reauth=new PrismaClient({datasources:{db:{url:config.limiterUrl}}});
    const tickets=new PostgresRestoreUploadTickets(upload,config.installationId);
    const limiter=new PostgresBackupAttemptWindow(reauth,config.installationId);
    const stageVerifiedEnvelope=createRestoreStageClient({installationId:config.installationId,operatorOrigin:config.stageOrigin,
        callerToken:config.stageToken,operatorPublicKey:config.operatorPublicKey});
    runtime={fingerprint,handlers:{
        authorize:createRestoreUploadAuthorizationController({enabled:true,trustedOrigin:config.trustedOrigin,tickets,
            reauthenticate:(request,dispatch)=>submitProtectedBackupCommand(request,limiter,dispatch)}),
        stage:createRestoreUploadController({enabled:true,trustedOrigin:config.trustedOrigin,tickets,currentOwner,stageVerifiedEnvelope}),
    }};
    return runtime.handlers;
}
const deny=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handleRuntimeRestoreStage(request:Request,kind:keyof Handlers):Promise<Response>{
    if(process.env.MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_UI_ENABLED!=='1'||
        process.env.MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED!=='1')return deny(404);
    try{
        const {currentDatabaseBackupOwner}=await import('./owner-access');
        if(!await currentDatabaseBackupOwner())return deny(403);
        const run=await handlers(currentDatabaseBackupOwner);
        return run?await run[kind](request):deny(503);
    }catch{return deny(503);}
}
