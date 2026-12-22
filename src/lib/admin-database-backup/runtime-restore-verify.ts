import 'server-only';
import {createHash} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {parseRuntimeRestoreVerifyConfig} from './runtime-download-config';
import {PostgresRestoreRequests} from './restore-request';
import {PostgresControlRegistry} from './control-registry';
import {PostgresBackupAttemptWindow} from './reauth-window';
import {createRestoreVerifyClient} from './restore-verify-transport';
import {createRestoreVerifyController} from './restore-verify-controller';
let configured:{fingerprint:string;handler:ReturnType<typeof createRestoreVerifyController>}|undefined;
const deny=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handleRuntimeRestoreVerify(request:Request){
    if(process.env.MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_RESTORE_PREPARE_ENABLED!=='1'||
        process.env.MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_UI_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED!=='1')return deny(404);
    try{
        const {currentDatabaseBackupOwner}=await import('./owner-access');
        if(!await currentDatabaseBackupOwner())return deny(403);
        const config=parseRuntimeRestoreVerifyConfig(process.env);
        if(!config)return deny(503);
        const fingerprint=createHash('sha256').update(JSON.stringify(config)).digest('hex');
        if(configured&&configured.fingerprint!==fingerprint)return deny(503);
        if(!configured){
            const {submitProtectedBackupCommand}=await import('./backup-reauth');
            const registry=new PostgresRestoreRequests(new PrismaClient({datasources:{db:{url:config.requestUrl}}}),config.installationId);
            const readRegistry=new PostgresControlRegistry(new PrismaClient({datasources:{db:{url:config.readUrl}}}),config.installationId);
            const limiter=new PostgresBackupAttemptWindow(new PrismaClient({datasources:{db:{url:config.limiterUrl}}}),config.installationId);
            const verify=createRestoreVerifyClient({operatorOrigin:config.planOrigin,installationId:config.installationId,callerToken:config.verifyToken});
            configured={fingerprint,handler:createRestoreVerifyController({trustedOrigin:config.trustedOrigin,registry,readRegistry,currentOwner:currentDatabaseBackupOwner,verify,
                reauthenticate:(input,dispatch)=>submitProtectedBackupCommand(input,limiter,dispatch)})};
        }
        return await configured.handler(request);
    }catch{return deny(503);}
}
