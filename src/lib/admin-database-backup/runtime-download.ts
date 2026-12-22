import 'server-only';
import {PrismaClient} from '@prisma/client';
import {createHash} from 'node:crypto';
import {parseRuntimeDownloadConfig} from './runtime-download-config';
import {createBackupProofClient} from './backup-proof-transport';
import {createBackupBindingProofResolver} from './backup-binding-proof';
import {createPostgresBackupLeaseAcquirer} from './postgres-backup-lease';
import {PostgresBackupAttemptWindow} from './reauth-window';
import {submitProtectedBackupCommand} from './backup-reauth';
import {currentDatabaseBackupOwner} from './owner-access';
import {createBackupDownloadController} from './download-controller';
import type {RegistryView} from './control-registry';

let runtime:{fingerprint:string;handler:ReturnType<typeof createBackupDownloadController>}|undefined;

/** Only public-safe exact active intent for the owner-only page. No secrets or
 * provider/connection metadata returned to React or the browser. */
export function runtimeDownloadIntent(inventory:RegistryView|null){
    const config=parseRuntimeDownloadConfig(process.env);
    if(!config||!inventory||inventory.operation||inventory.revision!==inventory.catalog.revision||
        inventory.catalog.activeDatabaseId!==config.target.entryId)return null;
    const entry=inventory.catalog.entries.find(e=>e.id===config.target.entryId&&e.managed&&e.state==='active'&&e.revision===config.target.entryRevision);
    return entry?{kind:'download' as const,activeDatabaseId:entry.id,catalogRevision:inventory.catalog.revision}:null;
}

function handler(){
    const config=parseRuntimeDownloadConfig(process.env);
    if(!config)return null;
    const fingerprint=createHash('sha256').update(JSON.stringify([
        config.installationId,config.ownerId,config.leaseUrl,config.limiterUrl,config.target,config.trustedOrigin,config.proofOrigin,config.proofToken,
        config.proofPublicKey,config.exportConfig.databaseUrl,config.exportConfig.databaseCaFile,config.exportConfig.ageRecipient,
        config.exportConfig.signingKey.export({type:'pkcs8',format:'pem'}).toString(),
    ])).digest('hex');
    // Secrets/config changes require a deliberate process restart. Never
    // retain connections to a second deployment or silently use stale settings.
    if(runtime)return runtime.fingerprint===fingerprint?runtime.handler:null;
    const lease=new PrismaClient({datasources:{db:{url:config.leaseUrl}}});
    const reauth=new PrismaClient({datasources:{db:{url:config.limiterUrl}}});
    const limit=new PostgresBackupAttemptWindow(reauth,config.installationId);
    const requestProof=createBackupProofClient({operatorOrigin:config.proofOrigin,callerToken:config.proofToken});
    const resolveTrustedBinding=createBackupBindingProofResolver({installationId:config.installationId,operatorPublicKey:config.proofPublicKey,
        provisionedTarget:config.target,exportConfig:config.exportConfig,requestProof});
    runtime={fingerprint,handler:createBackupDownloadController({
        enabled:true,trustedOrigin:config.trustedOrigin,currentOwner:currentDatabaseBackupOwner,
        reauthenticate:(input,dispatch)=>submitProtectedBackupCommand(input,limit,dispatch),
        acquireVerifiedTarget:createPostgresBackupLeaseAcquirer({control:lease,installationId:config.installationId,resolveTrustedBinding}),
    })};
    return runtime.handler;
}

const deny=(status:number)=>new Response(null,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
/** Feature defaults off. A separate approved and provisioned independent
 * operator is mandatory; an absent/invalid response returns 503, never a dump. */
export async function handleRuntimeBackupDownload(request:Request):Promise<Response>{
    if(process.env.MRNODE_DATABASE_BACKUP_UI_ENABLED!=='1'||process.env.MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED!=='1')return deny(404);
    try{
        if(!await currentDatabaseBackupOwner())return deny(403);
        const run=handler();
        return run?await run(request):deny(503);
    }catch{return deny(503);}
}
