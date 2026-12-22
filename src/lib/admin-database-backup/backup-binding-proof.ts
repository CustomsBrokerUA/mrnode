import 'server-only';
import { createPrivateKey,createPublicKey,randomBytes,sign,verify } from 'node:crypto';
import { z } from 'zod';
import type { RegistryView } from './control-registry';
import type { DatabaseBackupConfig } from './export';
import { backupDatabaseDestination } from './export';
import { authorizeBackupTarget,type ObservedBackupTarget,type ProvisionedBackupTarget } from './target-binding';

const revision=z.number().int().min(0).max(2147483647);
const challengeSchema=z.object({
    installationId:z.string().uuid(),
    catalogRevision:revision,
    entryId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
    entryRevision:revision,
    nonce:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const destinationSchema=z.object({host:z.string().min(1).max(253),port:z.number().int().min(1).max(65535),database:z.string().min(1).max(63)}).strict();
const observedSchema=z.object({binding:z.literal('exclusive-direct'),providerResource:z.string().min(1).max(128),destination:destinationSchema}).strict();
const proofSchema=z.object({challenge:challengeSchema,observed:observedSchema,expiresAt:z.number().int().positive(),signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/)}).strict();
export type BackupBindingChallenge=z.infer<typeof challengeSchema>;
export type BackupBindingProof=z.infer<typeof proofSchema>;
const bytes=(challenge:BackupBindingChallenge,observed:ObservedBackupTarget,expiresAt:number)=>Buffer.from(JSON.stringify([
    'MRNODE_BACKUP_PHYSICAL_BINDING_V1',challenge.installationId,challenge.catalogRevision,challenge.entryId,challenge.entryRevision,challenge.nonce,
    observed.binding,observed.providerResource,observed.destination.host,observed.destination.port,observed.destination.database,expiresAt,
]),'utf8');
const sameChallenge=(a:BackupBindingChallenge,b:BackupBindingChallenge)=>a.installationId===b.installationId&&a.catalogRevision===b.catalogRevision&&
    a.entryId===b.entryId&&a.entryRevision===b.entryRevision&&a.nonce===b.nonce;

/** Independent operator, not the app. Only sign exact, current inventory and
 * independently provisioned/observed direct physical resource. The app holds
 * its own control lease while requesting this short-lived assertion. The
 * operator's read is read-only, not another row lock. */
export function createBackupBindingProofIssuer(input:{
    installationId:string;
    operatorPrivateKey:string;
    provisionedTarget(entryId:string):ProvisionedBackupTarget|null;
    readInventory():Promise<RegistryView|null>;
    observeTarget(target:ProvisionedBackupTarget,signal:AbortSignal):Promise<ObservedBackupTarget|null>;
}){
    const installationId=z.string().uuid().parse(input.installationId);
    const key=createPrivateKey(input.operatorPrivateKey);
    if(key.asymmetricKeyType!=='ed25519')throw new Error('Backup proof configuration invalid');
    return async(value:unknown,signal:AbortSignal):Promise<BackupBindingProof|null>=>{
        try{
            const c=challengeSchema.safeParse(value);
            if(!c.success||signal.aborted||c.data.installationId!==installationId)return null;
            const challenge=c.data,expected=input.provisionedTarget(challenge.entryId),inventory=await input.readInventory();
            if(!expected||!inventory||inventory.revision!==challenge.catalogRevision||
                expected.entryRevision!==challenge.entryRevision||expected.entryId!==challenge.entryId||inventory.operation!==null||
                inventory.catalog.revision!==challenge.catalogRevision||inventory.catalog.activeDatabaseId!==challenge.entryId||
                !inventory.catalog.entries.some(e=>e.id===challenge.entryId&&e.revision===challenge.entryRevision&&e.managed&&e.state==='active'))return null;
            const observed=await input.observeTarget(expected,signal);
            if(signal.aborted||!observed||authorizeBackupTarget({inventory,expected,observed},expected.destination)!==challenge.entryId)return null;
            const latest=await input.readInventory();
            if(signal.aborted||!latest||latest.revision!==challenge.catalogRevision||
                authorizeBackupTarget({inventory:latest,expected,observed},expected.destination)!==challenge.entryId)return null;
            const expiresAt=Date.now()+10_000;
            return {challenge,observed,expiresAt,signature:sign(null,bytes(challenge,observed,expiresAt),key).toString('base64')};
        }catch{return null;}
    };
}

/** Runtime resolver for createPostgresBackupLeaseAcquirer. The browser does not
 * choose the endpoint or provider. Request/response contains no database URL,
 * password, private key, archive key or customer data. This verifies the
 * independent operator's signed response; the caller must still keep the
 * independent registry lease through export and confirm release. */
export function createBackupBindingProofResolver(input:{
    installationId:string;
    operatorPublicKey:string;
    provisionedTarget:ProvisionedBackupTarget;
    exportConfig:DatabaseBackupConfig;
    requestProof(challenge:BackupBindingChallenge,signal:AbortSignal):Promise<unknown>;
}){
    const installationId=z.string().uuid().parse(input.installationId);
    const key=createPublicKey(input.operatorPublicKey);
    if(key.asymmetricKeyType!=='ed25519')throw new Error('Backup proof configuration invalid');
    const expected=Object.freeze({...input.provisionedTarget,destination:Object.freeze({...input.provisionedTarget.destination})});
    const config=Object.freeze({...input.exportConfig});
    return async(inventory:RegistryView,signal:AbortSignal)=>{
        try{
            if(signal.aborted||inventory.operation!==null||inventory.revision!==inventory.catalog.revision||
                inventory.catalog.activeDatabaseId!==expected.entryId||
                inventory.catalog.entries.find(e=>e.id===expected.entryId)?.revision!==expected.entryRevision)return null;
            const challenge:BackupBindingChallenge={installationId,catalogRevision:inventory.revision,
                entryId:expected.entryId,entryRevision:expected.entryRevision,nonce:randomBytes(32).toString('hex')};
            const parsed=proofSchema.safeParse(await input.requestProof(challenge,signal));
            if(signal.aborted||!parsed.success)return null;
            const p=parsed.data,now=Date.now(),signature=Buffer.from(p.signature,'base64');
            if(!sameChallenge(p.challenge,challenge)||p.expiresAt<=now||p.expiresAt-now>10_000||
                signature.toString('base64')!==p.signature||!verify(null,bytes(p.challenge,p.observed,p.expiresAt),key,signature)||
                authorizeBackupTarget({inventory,expected,observed:p.observed},backupDatabaseDestination(config.databaseUrl,config.databaseCaFile))!==expected.entryId)return null;
            return {expected,observed:p.observed,config};
        }catch{return null;}
    };
}
