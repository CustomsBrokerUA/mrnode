import 'server-only';
import {createHash} from 'node:crypto';
import {PrismaClient} from '@prisma/client';
import {parseRuntimeSwitchConfig} from './runtime-download-config';
import {PostgresControlRegistry} from './control-registry';
import {PostgresBackupAttemptWindow} from './reauth-window';
import {createSwitchAdmissionClient} from './switch-admission-transport';
import {createSwitchAdmissionController} from './switch-admission-controller';
let configured:{fingerprint:string;handler:ReturnType<typeof createSwitchAdmissionController>}|undefined;
const deny=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handleRuntimeSwitchAdmission(request:Request){
    if(!['MRNODE_DATABASE_BACKUP_SWITCH_ENABLED','MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_ENABLED','MRNODE_DATABASE_BACKUP_RESTORE_PREPARE_ENABLED',
        'MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED','MRNODE_DATABASE_BACKUP_UI_ENABLED','MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED'].every(k=>process.env[k]==='1'))return deny(404);
    try{
        const {currentDatabaseBackupOwner}=await import('./owner-access');
        if(!await currentDatabaseBackupOwner())return deny(403);
        const config=parseRuntimeSwitchConfig(process.env);
        if(!config)return deny(503);
        const fingerprint=createHash('sha256').update(JSON.stringify(config)).digest('hex');
        if(configured&&configured.fingerprint!==fingerprint)return deny(503);
        if(!configured){
            const {submitProtectedBackupCommand}=await import('./backup-reauth');
            const readRegistry=new PostgresControlRegistry(new PrismaClient({datasources:{db:{url:config.readUrl}}}),config.installationId);
            const limiter=new PostgresBackupAttemptWindow(new PrismaClient({datasources:{db:{url:config.limiterUrl}}}),config.installationId);
            const admit=createSwitchAdmissionClient({operatorOrigin:config.planOrigin,installationId:config.installationId,callerToken:config.switchToken});
            configured={fingerprint,handler:createSwitchAdmissionController({trustedOrigin:config.trustedOrigin,readRegistry,admit,
                reauthenticate:(input,dispatch)=>submitProtectedBackupCommand(input,limiter,dispatch)})};
        }
        return await configured.handler(request);
    }catch{return deny(503);}
}
