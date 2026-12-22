import 'server-only';
import {createPrivateKey,createPublicKey} from 'node:crypto';
import {z} from 'zod';
import {backupDatabaseDestination,type DatabaseBackupConfig} from './export';
import type {ProvisionedBackupTarget} from './target-binding';

function strictPrisma(value:string|undefined){
    if(!value)return null;
    const url=new URL(value),db=decodeURIComponent(url.pathname.slice(1)),role=decodeURIComponent(url.username);
    if(!['postgresql:','postgres:'].includes(url.protocol)||!url.hostname||!db||db.includes('/')||!role||!url.password||url.hash||
        [...url.searchParams.keys()].some(k=>!['sslmode','sslaccept','sslcert','schema','connection_limit','connect_timeout','pool_timeout'].includes(k)||
            url.searchParams.getAll(k).length!==1)||url.searchParams.get('sslmode')!=='require'||url.searchParams.get('sslaccept')!=='strict'||
        (url.searchParams.get('schema')??'public')!=='public')return null;
    const port=Number(url.port||5432);
    if(!Number.isSafeInteger(port)||port<1||port>65535)return null;
    return {url,db,role,host:url.hostname,port};
}
function httpsOrigin(value:string|undefined){
    if(!value)return null;
    const url=new URL(value);
    return url.protocol==='https:'&&url.origin===value&&!url.username&&!url.password?value:null;
}
function controlUrl(parsed:NonNullable<ReturnType<typeof strictPrisma>>){
    parsed.url.searchParams.set('connection_limit','1');
    parsed.url.searchParams.set('connect_timeout','3');
    parsed.url.searchParams.set('pool_timeout','3');
    return parsed.url.toString();
}

/** Server-provisioned, explicit opt-in only. No default signing key, endpoint
 * or role. The independent signed provider assertion is additionally required
 * under the registry lease for every export. No client-supplied configuration. */
export function parseRuntimeDownloadConfig(env:NodeJS.ProcessEnv){
    try{
        if(env.MRNODE_DATABASE_BACKUP_UI_ENABLED!=='1'||env.MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED!=='1'||
            !env.MRNODE_DATABASE_BACKUP_OWNER_ID?.trim())return null;
        const installationId=z.string().uuid().parse(env.MRNODE_DATABASE_CONTROL_INSTALLATION_ID);
        const application=strictPrisma(env.DATABASE_URL);
        const read=strictPrisma(env.MRNODE_DATABASE_CONTROL_READ_URL);
        const lease=strictPrisma(env.MRNODE_DATABASE_CONTROL_DOWNLOAD_URL);
        const limiter=strictPrisma(env.MRNODE_DATABASE_CONTROL_REAUTH_URL);
        if(!application||!read||!lease||!limiter||lease.host===application.host||lease.db===application.db||
            lease.host!==limiter.host||lease.port!==limiter.port||lease.db!==limiter.db||
            read.host!==lease.host||read.port!==lease.port||read.db!==lease.db||
            new Set([application.role,read.role,lease.role,limiter.role]).size!==4)return null;
        const exportUrl=env.MRNODE_DATABASE_BACKUP_EXPORT_URL;
        if(!exportUrl)return null;
        const ca=env.MRNODE_DATABASE_BACKUP_CA_FILE;
        const destination=backupDatabaseDestination(exportUrl,ca);
        if(destination.host!==application.host||destination.port!==application.port||
            destination.database!==application.db||decodeURIComponent(new URL(exportUrl).username)===application.role)return null;
        const entryId=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/).parse(env.MRNODE_DATABASE_BACKUP_ENTRY_ID);
        const rawRevision=env.MRNODE_DATABASE_BACKUP_ENTRY_REVISION;
        if(!rawRevision||!/^\d{1,10}$/.test(rawRevision))return null;
        const entryRevision=z.number().int().min(0).max(2147483647).parse(Number(rawRevision));
        const providerResource=z.string().min(1).max(128).parse(env.MRNODE_DATABASE_BACKUP_PROVIDER_RESOURCE);
        const target:ProvisionedBackupTarget={entryId,entryRevision,providerResource,destination};
        const ageRecipient=z.string().regex(/^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/).parse(env.MRNODE_DATABASE_BACKUP_AGE_RECIPIENT);
        if(!env.MRNODE_DATABASE_BACKUP_SIGNER_PRIVATE_KEY||!env.MRNODE_DATABASE_BACKUP_PROOF_PUBLIC_KEY)return null;
        const signingKey=createPrivateKey(env.MRNODE_DATABASE_BACKUP_SIGNER_PRIVATE_KEY);
        const proofKey=createPublicKey(env.MRNODE_DATABASE_BACKUP_PROOF_PUBLIC_KEY);
        if(signingKey.asymmetricKeyType!=='ed25519'||proofKey.asymmetricKeyType!=='ed25519'||
            createPublicKey(signingKey).equals(proofKey))return null;
        const exportConfig:DatabaseBackupConfig={databaseUrl:exportUrl,databaseCaFile:ca,ageRecipient,signingKey};
        const trustedOrigin=httpsOrigin(env.MRNODE_DATABASE_BACKUP_ORIGIN);
        const proofOrigin=httpsOrigin(env.MRNODE_DATABASE_BACKUP_PROOF_ORIGIN);
        const proofToken=z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(env.MRNODE_DATABASE_BACKUP_PROOF_CALLER_TOKEN);
        if(!trustedOrigin||!proofOrigin||trustedOrigin===proofOrigin)return null;
        return {installationId,ownerId:env.MRNODE_DATABASE_BACKUP_OWNER_ID,leaseUrl:controlUrl(lease),limiterUrl:controlUrl(limiter),target,exportConfig,
            trustedOrigin,proofOrigin,proofToken,proofPublicKey:proofKey.export({type:'spki',format:'pem'}).toString()};
    }catch{return null;}
}

/** Separate opt-in encrypted staging, never enables restore or a DB switch.
 * Current owner authentication still requires the active application DB; when
 * it is unavailable the independent offline recovery procedure is necessary. */
export function parseRuntimeUploadConfig(env:NodeJS.ProcessEnv){
    try{
        if(env.MRNODE_DATABASE_BACKUP_RESTORE_STAGE_ENABLED!=='1')return null;
        const base=parseRuntimeDownloadConfig(env);
        if(!base)return null;
        const upload=strictPrisma(env.MRNODE_DATABASE_CONTROL_UPLOAD_URL);
        const read=strictPrisma(env.MRNODE_DATABASE_CONTROL_READ_URL);
        const lease=strictPrisma(base.leaseUrl),reauth=strictPrisma(base.limiterUrl),app=strictPrisma(env.DATABASE_URL);
        if(!upload||!read||!lease||!reauth||!app||upload.host!==lease.host||upload.port!==lease.port||upload.db!==lease.db||
            new Set([read.role,lease.role,reauth.role,app.role,upload.role]).size!==5)return null;
        const stageOrigin=httpsOrigin(env.MRNODE_DATABASE_BACKUP_STAGE_ORIGIN);
        const stageToken=z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(env.MRNODE_DATABASE_BACKUP_STAGE_CALLER_TOKEN);
        if(!stageOrigin||stageOrigin===base.trustedOrigin||stageToken===base.proofToken)return null;
        return {installationId:base.installationId,ownerId:base.ownerId,uploadUrl:controlUrl(upload),limiterUrl:base.limiterUrl,
            trustedOrigin:base.trustedOrigin,stageOrigin,stageToken,operatorPublicKey:base.proofPublicKey,target:base.target};
    }catch{return null;}
}

/** A separate opt-in for asking a trusted operator to prepare a restore plan.
 * The runtime role can only reserve a receipt, never provision a provider DB.
 * No plan preparation when the independent services are not configured. */
export function parseRuntimePrepareConfig(env:NodeJS.ProcessEnv){
    try{
        if(env.MRNODE_DATABASE_BACKUP_RESTORE_PREPARE_ENABLED!=='1')return null;
        const upload=parseRuntimeUploadConfig(env),base=parseRuntimeDownloadConfig(env);
        if(!upload||!base)return null;
        const request=strictPrisma(env.MRNODE_DATABASE_CONTROL_RESTORE_REQUEST_URL);
        const stage=strictPrisma(upload.uploadUrl),lease=strictPrisma(base.leaseUrl),read=strictPrisma(env.MRNODE_DATABASE_CONTROL_READ_URL),
            reauth=strictPrisma(base.limiterUrl),app=strictPrisma(env.DATABASE_URL);
        if(!request||!stage||!lease||!read||!reauth||!app||request.host!==lease.host||request.port!==lease.port||request.db!==lease.db||
            new Set([app.role,read.role,lease.role,reauth.role,stage.role,request.role]).size!==6)return null;
        const planOrigin=httpsOrigin(env.MRNODE_DATABASE_BACKUP_RESTORE_OPERATOR_ORIGIN);
        const planToken=z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(env.MRNODE_DATABASE_BACKUP_RESTORE_CALLER_TOKEN);
        if(!planOrigin||planOrigin===base.trustedOrigin||[base.proofToken,upload.stageToken].includes(planToken))return null;
        return {installationId:base.installationId,ownerId:base.ownerId,requestUrl:controlUrl(request),limiterUrl:base.limiterUrl,
            trustedOrigin:base.trustedOrigin,planOrigin,planToken,operatorPublicKey:base.proofPublicKey,
            archivePublicKey:createPublicKey(base.exportConfig.signingKey).export({type:'spki',format:'pem'}).toString()};
    }catch{return null;}
}

/** Separate opt-in verification; no provider credentials or observations in app. */
export function parseRuntimeRestoreVerifyConfig(env:NodeJS.ProcessEnv){
    try{
        if(env.MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_ENABLED!=='1')return null;
        const prepare=parseRuntimePrepareConfig(env),upload=parseRuntimeUploadConfig(env),base=parseRuntimeDownloadConfig(env);
        const read=strictPrisma(env.MRNODE_DATABASE_CONTROL_READ_URL);
        if(!prepare||!upload||!base||!read)return null;
        const verifyToken=z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(env.MRNODE_DATABASE_BACKUP_RESTORE_VERIFY_CALLER_TOKEN);
        if([prepare.planToken,upload.stageToken,base.proofToken].includes(verifyToken))return null;
        return {...prepare,verifyToken,readUrl:controlUrl(read)};
    }catch{return null;}
}

/** Explicit separate switch admission. Requires operator verification feature
 * plus supported hosted preflight; switch processing is never in HTTP route. */
export function parseRuntimeSwitchConfig(env:NodeJS.ProcessEnv){
    try{
        if(env.MRNODE_DATABASE_BACKUP_SWITCH_ENABLED!=='1')return null;
        const verify=parseRuntimeRestoreVerifyConfig(env),upload=parseRuntimeUploadConfig(env),base=parseRuntimeDownloadConfig(env);
        if(!verify||!upload||!base)return null;
        const switchToken=z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(env.MRNODE_DATABASE_BACKUP_SWITCH_CALLER_TOKEN);
        if([verify.verifyToken,verify.planToken,upload.stageToken,base.proofToken].includes(switchToken))return null;
        return {...verify,switchToken};
    }catch{return null;}
}

export function parseRuntimeManagementConfig(env:NodeJS.ProcessEnv){
    try{
        if(env.MRNODE_DATABASE_BACKUP_MANAGEMENT_ENABLED!=='1')return null;
        const sw=parseRuntimeSwitchConfig(env),upload=parseRuntimeUploadConfig(env),base=parseRuntimeDownloadConfig(env);
        if(!sw||!upload||!base)return null;
        const managementToken=z.string().regex(/^[A-Za-z0-9_-]{32,128}$/).parse(env.MRNODE_DATABASE_BACKUP_MANAGEMENT_CALLER_TOKEN);
        if([sw.switchToken,sw.verifyToken,sw.planToken,upload.stageToken,base.proofToken].includes(managementToken))return null;
        return {...sw,managementToken};
    }catch{return null;}
}
