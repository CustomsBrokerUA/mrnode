import 'server-only';
import {createHash,randomBytes} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import type {CatalogOwner} from './catalog-policy';
import {lockBackupRegistryView} from './control-registry';

const id=z.string().uuid();
const rev=z.number().int().min(0).max(2147483647);
const digestPattern=/^[a-f0-9]{64}$/;
const tokenPattern=/^[a-f0-9]{64}$/;
const maxBytes=256*1024*1024;
const digest=(token:string)=>createHash('sha256').update(token,'utf8').digest('hex');
const ownerValid=(owner:CatalogOwner)=>typeof owner.id==='string'&&owner.id.length>=1&&owner.id.length<=128&&
    rev.safeParse(owner.sessionVersion).success;

type TicketRow={receipt_id:string;catalog_revision:number};
export type UploadClaim={receiptId:string;catalogRevision:number};
export type VerifiedStageProof={receiptId:string;ciphertextSha256:string;archiveBytes:number};

/** Durable one-time pre-authenticated encrypted upload grants. Scope is exact
 * current owner and session, exact idle registry revision, and expiry from
 * the independent control DB clock. No raw ticket, key or file content stored.
 * Claim is consumed before accepting stream; a failed/unknown upload does not
 * recycle it. A verified staged file is NOT permission to open or restore a DB. */
export class PostgresRestoreUploadTickets{
    private readonly installationId:string;
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,installationId:string){this.installationId=id.parse(installationId);}
    async issue(input:{owner:CatalogOwner;catalogRevision:number;receiptId:string}){
        const {owner,catalogRevision,receiptId}=input;
        if(!ownerValid(owner)||!rev.safeParse(catalogRevision).success||!id.safeParse(receiptId).success)return null;
        const token=randomBytes(32).toString('hex'),hash=digest(token);
        try{
            return await this.control.$transaction(async tx=>{
                const row=await lockBackupRegistryView(tx,this.installationId);
                if(!row||row.operation||row.revision!==catalogRevision||row.catalog.revision!==catalogRevision)return null;
                const [active]=await tx.$queryRaw<Array<{n:number}>>`
                    SELECT count(*)::int AS n FROM mrnode_control.restore_upload_ticket
                    WHERE installation_id=${this.installationId}::uuid AND expires_at>clock_timestamp()
                `;
                if(active?.n!==0)return null;
                const created=await tx.$queryRaw<Array<{expires_at:Date}>>`
                    INSERT INTO mrnode_control.restore_upload_ticket(ticket_digest,installation_id,receipt_id,owner_id,session_version,catalog_revision)
                    VALUES(${hash},${this.installationId}::uuid,${receiptId}::uuid,${owner.id},${owner.sessionVersion},${catalogRevision})
                    RETURNING expires_at
                `;
                return created.length===1?{ticket:token,receiptId,expiresAt:created[0].expires_at.toISOString()}:null;
            });
        }catch{return null;}
    }
    async claim(token:string,owner:CatalogOwner):Promise<UploadClaim|null>{
        if(!tokenPattern.test(token)||!ownerValid(owner))return null;
        try{
            return await this.control.$transaction(async tx=>{
                const row=await lockBackupRegistryView(tx,this.installationId);
                if(!row||row.operation||row.catalog.revision!==row.revision)return null;
                const result=await tx.$queryRaw<TicketRow[]>`
                    UPDATE mrnode_control.restore_upload_ticket SET claimed_at=clock_timestamp()
                    WHERE ticket_digest=${digest(token)} AND installation_id=${this.installationId}::uuid
                      AND owner_id=${owner.id} AND session_version=${owner.sessionVersion} AND catalog_revision=${row.revision}
                      AND claimed_at IS NULL AND expires_at>clock_timestamp()
                    RETURNING receipt_id,catalog_revision
                `;
                return result.length===1?{receiptId:result[0].receipt_id,catalogRevision:result[0].catalog_revision}:null;
            });
        }catch{return null;}
    }
    /** Independently read the exact already-claimed slot before accepting an
     * encrypted stream on the separate staging operator. No row mutation. */
    async readClaimForStage(claim:UploadClaim):Promise<{expiresAt:string}|null>{
        if(!id.safeParse(claim.receiptId).success||!rev.safeParse(claim.catalogRevision).success)return null;
        try{
            return await this.control.$transaction(async tx=>{
                const rows=await tx.$queryRaw<Array<{expires_at:Date}>>`
                    SELECT t.expires_at FROM mrnode_control.restore_upload_ticket t
                    JOIN mrnode_control.registry r ON r.installation_id=t.installation_id
                    WHERE t.installation_id=${this.installationId}::uuid AND t.receipt_id=${claim.receiptId}::uuid
                      AND t.catalog_revision=${claim.catalogRevision} AND r.revision=t.catalog_revision
                      AND r.operation_id IS NULL AND t.claimed_at IS NOT NULL AND t.verified_at IS NULL
                      AND t.expires_at>clock_timestamp()
                `;
                return rows.length===1?{expiresAt:rows[0].expires_at.toISOString()}:null;
            });
        }catch{return null;}
    }

    /** The independent staged-envelope verifier supplies the proof, never a
     * browser or request body. Recheck current registry before accepting receipt. */
    async verifyStage(claim:UploadClaim,owner:CatalogOwner,proof:VerifiedStageProof):Promise<boolean>{
        if(!ownerValid(owner)||!id.safeParse(claim.receiptId).success||proof.receiptId!==claim.receiptId||
            !rev.safeParse(claim.catalogRevision).success||!digestPattern.test(proof.ciphertextSha256)||
            !Number.isSafeInteger(proof.archiveBytes)||proof.archiveBytes<=72||proof.archiveBytes>maxBytes)return false;
        try{
            return await this.control.$transaction(async tx=>{
                const row=await lockBackupRegistryView(tx,this.installationId);
                if(!row||row.operation||row.revision!==claim.catalogRevision||row.catalog.revision!==claim.catalogRevision)return false;
                const changed=await tx.$executeRaw`
                    UPDATE mrnode_control.restore_upload_ticket SET verified_at=clock_timestamp(),
                      ciphertext_sha256=${proof.ciphertextSha256},archive_bytes=${proof.archiveBytes}
                    WHERE receipt_id=${claim.receiptId}::uuid AND installation_id=${this.installationId}::uuid
                      AND owner_id=${owner.id} AND session_version=${owner.sessionVersion} AND catalog_revision=${row.revision}
                      AND claimed_at IS NOT NULL AND verified_at IS NULL AND expires_at>clock_timestamp()
                `;
                return changed===1;
            });
        }catch{return false;}
    }
}
