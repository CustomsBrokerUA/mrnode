import 'server-only';
import {randomUUID} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import {lockBackupRegistryView} from './control-registry';

const uuid=z.string().uuid(),rev=z.number().int().min(0).max(2147483647);
const resource=/^[a-zA-Z0-9_/-]{1,128}$/;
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
                row.catalog.entries.some(entry=>entry.id===generated.targetEntryId))return null;
            const [pending]=await tx.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM mrnode_control.restore_request WHERE installation_id=${this.installationId}::uuid AND completed_at IS NULL`;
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
                  AND ciphertext_sha256=${r.ciphertextSha256} AND provision_started_at IS NULL AND plan_issued_at IS NULL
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
            !resource.test(targetResource)||targetDatabase!==names(r.restoreId).targetDatabase||
            !Number.isFinite(expiresAt.getTime())||expiresAt.getTime()<=Date.now()||expiresAt.getTime()-Date.now()>15*60*1000)return false;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation||row.revision!==r.catalogRevision||row.catalog.revision!==r.catalogRevision||
                row.catalog.activeDatabaseId!==r.sourceEntryId)return false;
            const changed=await tx.$executeRaw`
                UPDATE mrnode_control.restore_request SET target_resource=${targetResource},target_database=${targetDatabase},
                    plan_expires_at=${expiresAt},plan_issued_at=clock_timestamp()
                WHERE restore_id=${r.restoreId}::uuid AND receipt_id=${r.receiptId}::uuid AND installation_id=${this.installationId}::uuid
                  AND catalog_revision=${r.catalogRevision} AND source_entry_id=${r.sourceEntryId} AND target_entry_id=${r.targetEntryId}
                  AND ciphertext_sha256=${r.ciphertextSha256} AND provision_started_at IS NOT NULL AND plan_issued_at IS NULL
            `;
            return changed===1;
        });}catch{return false;}
    }
}
