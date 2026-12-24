import 'server-only';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import type {RestoreReservation,RestoredCandidateObservation} from './restore-request';
import type {AccessSnapshot} from './recovery-access';
import {compareRecoveryAccess} from './recovery-access';
import {collectRecoveryAccessEvidence,compareObservedRecoveryEvidence,type ObservedAccessEvidence} from './recovery-access-observer';
import {isRecoveryCoverageComplete} from './recovery-coverage';
import {distinctRecoveryProviderResources,isRecoveryProviderResource} from './provider-resource-id.mjs';

export type PendingRestoreTarget={resource:string;database:string;role:string};
const uuid=z.string().uuid(),revision=z.number().int().min(0).max(2147483647);
const resource=z.string().refine(isRecoveryProviderResource);
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const physicalId=z.string().regex(/^[0-9]{1,20}$/);
const readerRole=z.string().regex(/^[a-z][a-z0-9_]{2,62}$/),databaseName=z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,62}$/);
const physicalSchema=z.object({
    installationId:uuid,restoreId:uuid,receiptId:uuid,catalogRevision:revision,
    sourceEntryId:z.string().min(1).max(128),targetEntryId:z.string().min(1).max(128),
    sourceResource:resource,targetResource:resource,sourceDatabase:databaseName,sourceObserverRole:readerRole,targetObserverRole:readerRole,targetDatabase:z.string().regex(/^mrnode_restore_[a-f0-9]{16}$/),
    targetRole:z.string().regex(/^mrnode_restore_role_[a-f0-9]{16}$/),
    sourceSystemIdentifier:physicalId,targetSystemIdentifier:physicalId,ciphertextSha256:hash,checkedAtMs:z.number().int().positive(),
    providerIdentityVerified:z.literal(true),restoreReceiptVerified:z.literal(true),integrityVerified:z.literal(true),
    schemaCompatible:z.literal(true),restoreRoleClosed:z.literal(true),runtimeLoginClosed:z.literal(true),
    backgroundSyncDisabled:z.literal(true),sourceObservationReadOnly:z.literal(true),targetObservationReadOnly:z.literal(true),
}).strict();
export type RestoreCandidatePhysicalProof=z.infer<typeof physicalSchema>;
export type RestoreCurrentAuthority={snapshot:AccessSnapshot;epoch:number;complete:boolean;coverageVersion:string|null;coverageMask:number};
type Scope={reservation:RestoreReservation;target:PendingRestoreTarget;sourceResource:string};
const fresh=(checked:number,now:number)=>Number.isSafeInteger(checked)&&checked<=now&&now-checked<=60000;

function exactPhysical(scope:Scope,raw:unknown,now:number):RestoreCandidatePhysicalProof|null{
    const p=physicalSchema.safeParse(raw);if(!p.success)return null;
    const r=scope.reservation,o=p.data,suffix=r.restoreId.replace(/-/g,'').toLowerCase().slice(0,16);
    if(o.installationId!==r.installationId||o.restoreId!==r.restoreId||o.receiptId!==r.receiptId||o.catalogRevision!==r.catalogRevision||
        o.sourceEntryId!==r.sourceEntryId||o.targetEntryId!==r.targetEntryId||o.sourceResource!==scope.sourceResource||
        r.sourceEntryId===r.targetEntryId||r.targetEntryId!=='restore-'+r.restoreId||
        o.targetResource!==scope.target.resource||o.targetDatabase!==scope.target.database||o.targetRole!==scope.target.role||
        o.targetDatabase!==r.targetDatabase||o.targetRole!==r.targetRole||r.targetDatabase!=='mrnode_restore_'+suffix||
        r.targetRole!=='mrnode_restore_role_'+suffix||o.ciphertextSha256!==r.ciphertextSha256||
        !distinctRecoveryProviderResources(o.sourceResource,o.targetResource)||o.sourceSystemIdentifier===o.targetSystemIdentifier||
        !fresh(o.checkedAtMs,now))return null;
    return o;
}

/** Build the ordinary-candidate evidence only from an independent, exact
 * physical observation AND current access artifacts of both databases.
 * Equal counts or content excluding passwords cannot grant access. A restored
 * historical credential/session/grant mismatch requires separate review, not
 * copying old credentials back to source or fabricating a matching epoch. */
export function bindOrdinaryRestoreObservation(input:Scope&{
    before:RestoreCandidatePhysicalProof;after:RestoreCandidatePhysicalProof;
    sourceAccess:ObservedAccessEvidence|null;candidateAccess:ObservedAccessEvidence|null;
    authority:RestoreCurrentAuthority|null;nowMs:number;
}):RestoredCandidateObservation|null{
    const {reservation:r,authority:a,nowMs}=input;
    const before=exactPhysical(input,input.before,nowMs),after=exactPhysical(input,input.after,nowMs);
    if(!before||!after||after.checkedAtMs<before.checkedAtMs||
        before.sourceSystemIdentifier!==after.sourceSystemIdentifier||before.targetSystemIdentifier!==after.targetSystemIdentifier||
        before.sourceDatabase!==after.sourceDatabase||before.sourceObserverRole!==after.sourceObserverRole||before.targetObserverRole!==after.targetObserverRole||
        !a||a.complete!==true||!revision.safeParse(a.epoch).success||!isRecoveryCoverageComplete(a.coverageVersion,a.coverageMask)||
        !input.sourceAccess||!input.candidateAccess||
        !compareObservedRecoveryEvidence(input.sourceAccess,input.candidateAccess))return null;
    const authority={snapshot:a.snapshot,epoch:a.epoch,complete:true,independentlyCollected:true};
    if(compareRecoveryAccess(input.sourceAccess.snapshot,authority,a.epoch)!=='ready'||
        compareRecoveryAccess(input.candidateAccess.snapshot,authority,a.epoch)!=='ready')return null;
    return {restoreId:r.restoreId,targetResource:after.targetResource,targetDatabase:after.targetDatabase,
        ciphertextSha256:r.ciphertextSha256,checkedAtMs:after.checkedAtMs,separatePhysical:true,
        integrityVerified:true,schemaCompatible:true,restoreRoleClosed:true,runtimeLoginClosed:true,
        backgroundSyncDisabled:true,authorizationEpoch:a.epoch,candidateSnapshot:input.candidateAccess.snapshot};
}

/** Independently provisioned operator only; clients must be fixed scoped
 * read-only source and candidate connections, never URLs from a request.
 * The physical observer must independently verify the actual provider/SQL
 * binding, receipt integrity and isolation of both clients before AND after
 * the credential-bearing read. No credentials leave this protected process.
 * The registry later compares the resulting snapshot with the currently
 * recorded complete authority under its lock. No catalog/role mutation here. */
export function createOrdinaryRestoreCandidateObserver(input:{
    sourceResource:string;sourceDatabase:string;sourceObserverRole:string;targetObserverRole:string;source:Pick<PrismaClient,'$transaction'>;
    targetClient(target:Readonly<PendingRestoreTarget>,reservation:Readonly<RestoreReservation>):Promise<Pick<PrismaClient,'$transaction'>|null>;
    accessKey:Buffer;
    attest(scope:Readonly<Scope>,signal:AbortSignal):Promise<RestoreCandidatePhysicalProof|null>;
    readAuthority(installationId:string,signal:AbortSignal):Promise<RestoreCurrentAuthority|null>;
}){
    if(!isRecoveryProviderResource(input.sourceResource)||!databaseName.safeParse(input.sourceDatabase).success||
        !readerRole.safeParse(input.sourceObserverRole).success||!readerRole.safeParse(input.targetObserverRole).success||
        input.sourceObserverRole===input.targetObserverRole||!Buffer.isBuffer(input.accessKey)||input.accessKey.length<32)throw new Error('Candidate observer unavailable');
    return async(target:PendingRestoreTarget,reservation:RestoreReservation,signal:AbortSignal)=>{
        try{
            if(signal.aborted)return null;
            const scope={target:Object.freeze({...target}),reservation:Object.freeze({...reservation}),sourceResource:input.sourceResource};
            const before=await input.attest(scope,signal);
            if(signal.aborted||!before||!exactPhysical(scope,before,Date.now())||before.sourceDatabase!==input.sourceDatabase||
                before.sourceObserverRole!==input.sourceObserverRole||before.targetObserverRole!==input.targetObserverRole||
                before.targetObserverRole===reservation.targetRole)return null;
            const candidate=await input.targetClient(scope.target,scope.reservation);
            if(!candidate||signal.aborted)return null;
            const [sourceAccess,candidateAccess]=await Promise.all([
                collectRecoveryAccessEvidence(input.source,input.accessKey,{database:input.sourceDatabase,systemIdentifier:before.sourceSystemIdentifier,role:input.sourceObserverRole}),
                collectRecoveryAccessEvidence(candidate,input.accessKey,{database:target.database,systemIdentifier:before.targetSystemIdentifier,role:input.targetObserverRole}),
            ]);
            if(signal.aborted||!compareObservedRecoveryEvidence(sourceAccess,candidateAccess))return null;
            const authority=await input.readAuthority(reservation.installationId,signal);
            if(!authority||signal.aborted)return null;
            const after=await input.attest(scope,signal);
            return after&&!signal.aborted?bindOrdinaryRestoreObservation({
                ...scope,before,after,sourceAccess,candidateAccess,authority,nowMs:Date.now(),
            }):null;
        }catch{return null;}
    };
}
