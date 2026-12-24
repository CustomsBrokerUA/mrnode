import 'server-only';
import {createPublicKey,createHash,randomUUID,randomBytes,verify,type KeyObject} from 'node:crypto';
import type {PrismaClient} from '@prisma/client';
import {z} from 'zod';
import {lockBackupRegistryView} from './control-registry';
const uuid=z.string().uuid(),revision=z.number().int().min(0).max(2147483647);
const purposeSchema=z.enum(['inspect','stage-archive','prepare-isolated','quarantine-isolated']);
export type RecoveryPurpose=z.infer<typeof purposeSchema>;
const challengeSchema=z.object({installationId:uuid,challengeId:uuid,keyGeneration:z.number().int().min(1).max(2147483647),
    catalogRevision:revision,purpose:purposeSchema,receiptId:uuid.nullable(),nonce:z.string().regex(/^[a-f0-9]{64}$/),expiresAt:z.number().int().positive()}).strict();
export type OwnerRecoveryChallenge=z.infer<typeof challengeSchema>;
const issueSchema=z.object({installationId:uuid,purpose:purposeSchema,receiptId:uuid.nullable(),nonce:z.string().regex(/^[a-f0-9]{64}$/),requestedAt:z.number().int().positive()}).strict();
export type OwnerRecoveryIssue=z.infer<typeof issueSchema>;
export function ownerRecoveryIssueBytes(raw:OwnerRecoveryIssue){
    const r=issueSchema.parse(raw);
    return Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_ISSUE_V1',r.installationId,r.purpose,r.receiptId,r.nonce,r.requestedAt]),'utf8');
}
function signatureBytes(signature:unknown){
    if(typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature))return null;
    const bytes=Buffer.from(signature,'base64');return bytes.toString('base64')===signature?bytes:null;
}
export function ownerRecoveryBytes(challenge:OwnerRecoveryChallenge){
    const c=challengeSchema.parse(challenge);
    return Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_V1',c.installationId,c.challengeId,c.keyGeneration,c.catalogRevision,c.purpose,c.receiptId,c.nonce,c.expiresAt]),'utf8');
}
export function ownerRecoveryKeyFingerprint(key:KeyObject){
    if(key.type!=='public'||key.asymmetricKeyType!=='ed25519')throw new Error('Invalid offline owner public key');
    return createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');
}
type Identity={owner_id:string;key_fingerprint:string;public_key:string;generation:number;active:boolean};
/** Isolated gateway only: no application database or password dependency.
 * Scoped proof allows inspect or preparing isolated recovery only, never
 * activation/deletion or admitting public traffic. Trusted caller must still
 * verify archive and independent authority. Enrollment is separate. */
export class PostgresOfflineOwnerRecovery{
    private readonly installationId:string;
    constructor(private readonly control:Pick<PrismaClient,'$transaction'>,installationId:string,private readonly ownerId:string){
        this.installationId=uuid.parse(installationId);
        if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(ownerId))throw new Error('Invalid owner scope');
    }
    /** Synthetic independent actor namespace, never an app session. A
     * rotated key changes the actor fingerprint/generation, invalidating
     * all outstanding staging grants. This alone is not authentication:
     * caller must hold a consumed signed challenge or one-time stage ticket. */
    async currentOfflineOwner(){
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||row.operation)return null;
            const [identity]=await tx.$queryRaw<Identity[]>`SELECT owner_id,key_fingerprint,public_key,generation,active
                FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid`;
            if(!identity?.active||identity.owner_id!==this.ownerId||ownerRecoveryKeyFingerprint(createPublicKey(identity.public_key))!==identity.key_fingerprint)return null;
            return {id:'offline:'+identity.key_fingerprint,email:'offline@recovery.invalid',sessionVersion:identity.generation};
        });}catch{return null;}
    }
    async issue(raw:unknown,signature:unknown):Promise<OwnerRecoveryChallenge|null>{
        const parsed=issueSchema.safeParse(raw),sig=signatureBytes(signature),now=Date.now();
        if(!parsed.success||!sig||parsed.data.installationId!==this.installationId||
            Math.abs(now-parsed.data.requestedAt)>60000)return null;
        const {purpose,receiptId}=parsed.data;
        if((['prepare-isolated','quarantine-isolated'].includes(purpose))!==(receiptId!==null))return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||(row.operation&&purpose!=='inspect'))return null;
            const [identity]=await tx.$queryRaw<Identity[]>`SELECT owner_id,key_fingerprint,public_key,generation,active
                FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid`;
            if(!identity?.active||identity.owner_id!==this.ownerId)return null;
            const key=createPublicKey(identity.public_key);
            if(ownerRecoveryKeyFingerprint(key)!==identity.key_fingerprint||!verify(null,ownerRecoveryIssueBytes(parsed.data),key,sig))return null;
            const [budget]=await tx.$queryRaw<Array<{n:number}>>`SELECT count(*)::int n FROM mrnode_control.owner_recovery_challenge
                WHERE installation_id=${this.installationId}::uuid AND issued_at>clock_timestamp()-interval '10 minutes'`;
            if(!budget||budget.n>=8)return null;
            const challengeId=randomUUID(),nonce=randomBytes(32).toString('hex'),expiresAt=Date.now()+120000;
            const inserted=await tx.$executeRaw`INSERT INTO mrnode_control.owner_recovery_challenge(challenge_id,installation_id,key_generation,catalog_revision,purpose,receipt_id,nonce,request_nonce,expires_at)
                VALUES(${challengeId}::uuid,${this.installationId}::uuid,${identity.generation},${row.revision},${purpose},${receiptId}::uuid,${nonce},${parsed.data.nonce},${new Date(expiresAt)}) ON CONFLICT DO NOTHING`;
            return inserted===1?{installationId:this.installationId,challengeId,keyGeneration:identity.generation,catalogRevision:row.revision,purpose,receiptId,nonce,expiresAt}:null;
        });}catch{return null;}
    }
    /** Consume the exact signed one-time challenge under independent registry
     * lock. Only an in-process dispatcher receives the authorization; no
     * reusable bearer or login created. Failed attempts do not perform effects. */
    async consume(raw:unknown,signature:unknown):Promise<OwnerRecoveryChallenge|null>{
        const parsed=challengeSchema.safeParse(raw),bytes=signatureBytes(signature);
        if(!parsed.success||parsed.data.installationId!==this.installationId||!bytes)return null;
        const c=parsed.data;
        if((['prepare-isolated','quarantine-isolated'].includes(c.purpose))!==(c.receiptId!==null)||c.expiresAt<=Date.now()||c.expiresAt-Date.now()>120000)return null;
        try{return await this.control.$transaction(async tx=>{
            const row=await lockBackupRegistryView(tx,this.installationId);
            if(!row||(row.operation&&c.purpose!=='inspect')||row.revision!==c.catalogRevision)return null;
            const [identity]=await tx.$queryRaw<Identity[]>`SELECT owner_id,key_fingerprint,public_key,generation,active
                FROM mrnode_control.owner_recovery_identity WHERE installation_id=${this.installationId}::uuid`;
            if(!identity?.active||identity.owner_id!==this.ownerId||identity.generation!==c.keyGeneration)return null;
            const key=createPublicKey(identity.public_key);
            if(ownerRecoveryKeyFingerprint(key)!==identity.key_fingerprint||!verify(null,ownerRecoveryBytes(c),key,bytes))return null;
            const changed=await tx.$executeRaw`UPDATE mrnode_control.owner_recovery_challenge SET consumed_at=clock_timestamp()
                WHERE challenge_id=${c.challengeId}::uuid AND installation_id=${this.installationId}::uuid AND key_generation=${c.keyGeneration}
                AND catalog_revision=${c.catalogRevision} AND purpose=${c.purpose} AND receipt_id IS NOT DISTINCT FROM ${c.receiptId}::uuid AND nonce=${c.nonce} AND expires_at=${new Date(c.expiresAt)}
                AND expires_at>clock_timestamp() AND consumed_at IS NULL`;
            return changed===1?c:null;
        });}catch{return null;}
    }
}
