import 'server-only';
import {randomUUID} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import {lockBackupRegistryView} from './control-registry';
import {compareRecoveryAccess,type AccessSnapshot} from './recovery-access';
import {isRecoveryCoverageComplete} from './recovery-coverage';

const uuid=z.string().uuid(),rev=z.number().int().min(0).max(2147483647);
import {isRecoveryProviderResource} from './provider-resource-id.mjs';
export type RestoredCandidateObservation={
    restoreId:string;targetResource:string;targetDatabase:string;ciphertextSha256:string;checkedAtMs:number;
    separatePhysical:boolean;integrityVerified:boolean;schemaCompatible:boolean;restoreRoleClosed:boolean;
    runtimeLoginClosed:boolean;backgroundSyncDisabled:boolean;authorizationEpoch:number;
    candidateSnapshot:AccessSnapshot;
};
export type RestoreReservation={restoreId:string;receiptId:string;installationId:string;catalogRevision:number;
    sourceEntryId:string;targetEntryId:string;ciphertextSha256:string;targetDatabase:string;targetRole:string};
const names=(restoreId:string)=>{const suffix=restoreId.replace(/-/g,'').toLowerCase().slice(0,16);
    return {targetEntryId:'restore-'+restoreId,targetDatabase:'mrnode_restore_'+suffix,targetRole:'mrnode_restore_role_'+suffix};};
const validOwner=(owner:CatalogOwner)=>owner.id.length>0&&owner.id.length<=128&&rev.safeParse(owner.sessionVersion).success;

/** Independent operator's durable restore reservation. Must only be called
 * after explicit owner reauthentication for restore-separate. A verified
 * stage receipt is not itself approval to allocate or restore a database. */
export class PostgresRestoreRequests{
    private readonly installationId:string;
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,installationId:string){this.installationId=uuid.parse(installationId);}
    async reserve(input:{owner:CatalogOwner;receiptId:string;catalogRevision:number;authorizedRestore:boolean}):Promise<RestoreReservation|null>{
        const {owner,receiptId,catalogRevision}=input;
        if(input.authorizedRestore!==true||!validOwner(owner)||!uuid.safeParse(receiptId).success||!rev.safeParse(catalogRevision).success)return null;
        const restoreId=randomUUID(),generated=names(restoreId);
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.catalog.revision!==row.revision||row.revision!==catalogRevision||
                row.catalog.entries.some(entry=>entry.id===generated.targetEntryId||entry.state==='deleting'||entry.state==='restoring'))return null;
            const [pending]=await tx.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid AND completed_at IS NULL AND emergency_promoted_at IS NULL AND abandoned_at IS NULL`;
            if(pending?.n!==0)return null;
            const [ticket]=await tx.$queryRaw<Array<{digest:string}>>`
                SELECT ciphertext_sha256 AS digest FROM mrnode_control.restore_upload_ticket
                WHERE installation_id=${this.installationId}::uuid AND receipt_id=${receiptId}::uuid
                AND owner_id=${owner.id} AND session_version=${owner.sessionVersion} AND catalog_revision=${catalogRevision}
                AND verified_at IS NOT NULL AND expires_at>clock_timestamp()
            `;
            if(!ticket||!/^[a-f0-9]{64}$/.test(ticket.digest))return null;
            const sourceEntryId=row.catalog.activeDatabaseId;
            const inserted=await tx.$executeRaw`
                INSERT INTO mrnode_control.restore_request(restore_id,receipt_id,installation_id,catalog_revision,source_entry_id,target_entry_id,
                    owner_id,session_version,ciphertext_sha256)
                VALUES(${restoreId}::uuid,${receiptId}::uuid,${this.installationId}::uuid,${catalogRevision},${sourceEntryId},${generated.targetEntryId},
                    ${owner.id},${owner.sessionVersion},${ticket.digest}) ON CONFLICT DO NOTHING
            `;
            return inserted===1?{restoreId,receiptId,installationId:this.installationId,catalogRevision,sourceEntryId,
                ciphertextSha256:ticket.digest,...generated}:null;
        });}catch{return null;}
    }
    /** Commit the single provisioning attempt before any external creation.
     * Unknown result is deliberately not retried. */
    async claimProvisioning(r:RestoreReservation):Promise<boolean>{
        if(r.installationId!==this.installationId||!uuid.safeParse(r.restoreId).success||!uuid.safeParse(r.receiptId).success)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==r.catalogRevision||row.catalog.revision!==r.catalogRevision||
                row.catalog.activeDatabaseId!==r.sourceEntryId)return false;
            const changed=await tx.$executeRaw`
                UPDATE mrnode_control.restore_request SET provision_started_at=clock_timestamp()
                WHERE restore_id=${r.restoreId}::uuid AND receipt_id=${r.receiptId}::uuid AND installation_id=${this.installationId}::uuid
                  AND catalog_revision=${r.catalogRevision} AND source_entry_id=${r.sourceEntryId} AND target_entry_id=${r.targetEntryId}
                  AND ciphertext_sha256=${r.ciphertextSha256} AND provision_started_at IS NULL AND plan_issued_at IS NULL AND abandoned_at IS NULL
            `;
            return changed===1;
        });}catch{return false;}
    }

    /** Commit exact independently provisioned target BEFORE publishing the
     * signed temporary restore plan. No automatic re-issue after an uncertain
     * reply. Provider credential is never persisted in this registry. */
    async recordPlanIssued(input:{reservation:RestoreReservation;targetResource:string;targetDatabase:string;expiresAt:Date}):Promise<boolean>{
        const {reservation:r,targetResource,targetDatabase,expiresAt}=input;
        if(r.installationId!==this.installationId||!uuid.safeParse(r.restoreId).success||!uuid.safeParse(r.receiptId).success||
            !isRecoveryProviderResource(targetResource)||targetDatabase!==names(r.restoreId).targetDatabase||
            !Number.isFinite(expiresAt.getTime())||expiresAt.getTime()<=Date.now()||expiresAt.getTime()-Date.now()>15*60*1000)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId,true);
            if(!row||row.operation||row.revision!==r.catalogRevision||row.catalog.revision!==r.catalogRevision||
                row.catalog.activeDatabaseId!==r.sourceEntryId)return false;
            const changed=await tx.$executeRaw`
                UPDATE mrnode_control.restore_request SET target_resource=${targetResource},target_database=${targetDatabase},
                    plan_expires_at=${expiresAt},plan_issued_at=clock_timestamp()
                WHERE restore_id=${r.restoreId}::uuid AND receipt_id=${r.receiptId}::uuid AND installation_id=${this.installationId}::uuid
                  AND catalog_revision=${r.catalogRevision} AND source_entry_id=${r.sourceEntryId} AND target_entry_id=${r.targetEntryId}
                  AND ciphertext_sha256=${r.ciphertextSha256} AND provision_started_at IS NOT NULL AND plan_issued_at IS NULL AND abandoned_at IS NULL
            `;
            return changed===1;
        });}catch{return false;}
    }

    /** Exact durable candidate. The cabinet never submits provider IDs, URLs
     * or its own assertions of correctness. Only the issuing owner/session
     * and current catalog can request independent verification. */
    async pendingVerification(input:{owner:CatalogOwner;catalogRevision:number}):Promise<RestoreReservation|null>{
        if(!validOwner(input.owner)||!rev.safeParse(input.catalogRevision).success)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==input.catalogRevision||row.catalog.revision!==row.revision)return null;
            const records=await tx.$queryRaw<Array<{restore_id:string;receipt_id:string;source_entry_id:string;target_entry_id:string;ciphertext_sha256:string;target_database:string}>>`
                SELECT restore_id::text,receipt_id::text,source_entry_id,target_entry_id,ciphertext_sha256,target_database
                FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid
                AND catalog_revision=${row.revision} AND owner_id=${input.owner.id} AND session_version=${input.owner.sessionVersion}
                AND completed_at IS NULL AND plan_issued_at IS NOT NULL AND emergency_claim_id IS NULL AND abandoned_at IS NULL
            `;
            if(records.length!==1)return null;
            const x=records[0],generated=names(x.restore_id);
            if(!uuid.safeParse(x.restore_id).success||!uuid.safeParse(x.receipt_id).success||x.source_entry_id!==row.catalog.activeDatabaseId||
                generated.targetEntryId!==x.target_entry_id||generated.targetDatabase!==x.target_database||!/^[a-f0-9]{64}$/.test(x.ciphertext_sha256))return null;
            return {restoreId:x.restore_id,receiptId:x.receipt_id,installationId:this.installationId,catalogRevision:row.revision,
                sourceEntryId:x.source_entry_id,ciphertextSha256:x.ciphertext_sha256,...generated};
        });}catch{return null;}
    }

    /** Operator observes the pending target against independently provisioned
     * identity, not against a destination provided by the browser. */
    async pendingTarget(r:RestoreReservation):Promise<{resource:string;database:string;role:string}|null>{
        if(r.installationId!==this.installationId||!uuid.safeParse(r.restoreId).success||!uuid.safeParse(r.receiptId).success)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            const generated=names(r.restoreId);
            if(!row||row.operation||row.revision!==r.catalogRevision||row.catalog.activeDatabaseId!==r.sourceEntryId||
                generated.targetEntryId!==r.targetEntryId||generated.targetDatabase!==r.targetDatabase||generated.targetRole!==r.targetRole)return null;
            const [record]=await tx.$queryRaw<Array<{target_resource:string;target_database:string}>>`
                SELECT target_resource,target_database FROM mrnode_control.restore_request
                WHERE restore_id=${r.restoreId}::uuid AND receipt_id=${r.receiptId}::uuid AND installation_id=${this.installationId}::uuid
                AND catalog_revision=${r.catalogRevision} AND source_entry_id=${r.sourceEntryId} AND target_entry_id=${r.targetEntryId}
                AND ciphertext_sha256=${r.ciphertextSha256} AND completed_at IS NULL AND plan_issued_at IS NOT NULL AND emergency_claim_id IS NULL AND abandoned_at IS NULL
            `;
            return record&&isRecoveryProviderResource(record.target_resource)&&record.target_database===r.targetDatabase?
                {resource:record.target_resource,database:record.target_database,role:r.targetRole}:null;
        });}catch{return null;}
    }

    /** Independent verification only. Register a *non-active* candidate after
     * exact target, restore receipt, closed roles, integrity/schema and full
     * independently recorded authorization equality are re-observed. This
     * neither opens the candidate nor grants permission to switch/delete. */
    async registerVerifiedCandidate(input:{
        reservation:RestoreReservation;observation:RestoredCandidateObservation;label:string;
    }){
        const {reservation:r,observation:o,label}=input,now=Date.now();
        if(r.installationId!==this.installationId||o.restoreId!==r.restoreId||o.targetDatabase!==r.targetDatabase||
            o.ciphertextSha256!==r.ciphertextSha256||!isRecoveryProviderResource(o.targetResource)||!label.trim()||label.length>200||
            !Number.isSafeInteger(o.checkedAtMs)||o.checkedAtMs>now||now-o.checkedAtMs>30*60*1000||
            !rev.safeParse(o.authorizationEpoch).success||o.separatePhysical!==true||o.integrityVerified!==true||
            o.schemaCompatible!==true||o.restoreRoleClosed!==true||o.runtimeLoginClosed!==true||o.backgroundSyncDisabled!==true)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==r.catalogRevision||row.catalog.revision!==r.catalogRevision||
                row.catalog.activeDatabaseId!==r.sourceEntryId||row.revision>=2147483647||row.catalog.entries.length>=100||
                row.catalog.entries.some(e=>e.id===r.targetEntryId))return null;
            const [record]=await tx.$queryRaw<Array<{target_resource:string;target_database:string;issued:boolean;done:boolean;plan_issued_at:Date}>>`
                SELECT target_resource,target_database,plan_issued_at,plan_issued_at IS NOT NULL AS issued,completed_at IS NOT NULL AS done
                FROM mrnode_control.restore_request
                WHERE restore_id=${r.restoreId}::uuid AND receipt_id=${r.receiptId}::uuid AND installation_id=${this.installationId}::uuid
                  AND catalog_revision=${r.catalogRevision} AND source_entry_id=${r.sourceEntryId} AND target_entry_id=${r.targetEntryId}
                  AND ciphertext_sha256=${r.ciphertextSha256} AND emergency_claim_id IS NULL AND abandoned_at IS NULL
            `;
            if(!record?.issued||record.done||record.target_resource!==o.targetResource||record.target_database!==o.targetDatabase||!record.plan_issued_at||o.checkedAtMs<record.plan_issued_at.getTime())return null;
            // Same registry -> advisory lock order as existing independent
            // authority readers; never rely on the restored copy's claims.
            await tx.$queryRaw`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${this.installationId}::text,31991::bigint))) AS recovery_lease`;
            const [authority]=await tx.$queryRaw<Array<{access_epoch:number;complete:boolean;coverage_version:string|null;coverage_mask:number;snapshot:AccessSnapshot}>>`
                SELECT access_epoch,complete,coverage_version,coverage_mask,snapshot FROM mrnode_control.recovery_authority
                WHERE installation_id=${this.installationId}::uuid
            `;
            if(!authority?.complete||authority.access_epoch!==o.authorizationEpoch||
                !isRecoveryCoverageComplete(authority.coverage_version,authority.coverage_mask)||
                compareRecoveryAccess(o.candidateSnapshot,{snapshot:authority.snapshot,epoch:authority.access_epoch,
                    complete:true,independentlyCollected:true},o.authorizationEpoch)!=='ready')return null;
            // Store only the selected access fields, never credentials or extra
            // arbitrary data supplied by a caller.
            const snapshot:AccessSnapshot={
                accounts:o.candidateSnapshot.accounts.map(({subject,enabled,sessionVersion,credentialEpoch,administrator})=>({subject,enabled,sessionVersion,credentialEpoch,administrator})),
                grants:o.candidateSnapshot.grants.map(({subject,company,role})=>({subject,company,role})),
            };
            const nextRevision=row.revision+1;
            const catalog={...row.catalog,revision:nextRevision,entries:[...row.catalog.entries,
                {id:r.targetEntryId,label:label.trim(),revision:nextRevision,state:'restored' as const,managed:true,retentionHold:false}]};
            const updated=await tx.$executeRaw`
                UPDATE mrnode_control.registry SET revision=${nextRevision},catalog=${JSON.stringify(catalog)}::jsonb
                WHERE installation_id=${this.installationId}::uuid AND revision=${row.revision} AND operation_id IS NULL
            `;
            if(updated!==1)throw new Error('Restore registration unavailable');
            const marked=await tx.$executeRaw`
                UPDATE mrnode_control.restore_request SET completed_at=clock_timestamp(),candidate_revision=${nextRevision},
                    verification_epoch=${o.authorizationEpoch},verified_at=${new Date(o.checkedAtMs)},candidate_snapshot=${JSON.stringify(snapshot)}::jsonb
                WHERE restore_id=${r.restoreId}::uuid AND installation_id=${this.installationId}::uuid
                    AND completed_at IS NULL AND plan_issued_at IS NOT NULL AND emergency_claim_id IS NULL AND abandoned_at IS NULL
            `;
            if(marked!==1)throw new Error('Restore registration unavailable');
            return catalog;
        });}catch{return null;}
    }

}
