import 'server-only';
import {createHash,createPublicKey,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import {ownerRecoveryKeyFingerprint} from './offline-owner-recovery';
import {canonicalEmergencyReapproval,canonicalEmergencyEvidence} from './emergency-reapproval-canonical.mjs';
const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/),id=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/),rev=z.number().int().min(0).max(2147483647);
const common={installationId:uuid,restoreId:uuid,receiptId:uuid,claimId:uuid,decisionId:uuid,catalogRevision:rev,keyGeneration:rev.positive(),
    quarantineDigest:hash,evidenceDigest:hash,accountId:id,requestedAt:z.number().int().positive(),expiresAt:z.number().int().positive()};
const decisionSchema=z.discriminatedUnion('kind',[
    z.object({...common,kind:z.literal('account'),emailCommitment:hash,credentialCommitment:hash}).strict(),
    z.object({...common,kind:z.literal('owner-account'),emailCommitment:hash,credentialCommitment:hash}).strict(),
    z.object({...common,kind:z.literal('company-access'),companyId:id,role:z.enum(['OWNER','MEMBER','VIEWER']),accountApprovalId:uuid}).strict(),
]);
export type EmergencyReapprovalDecision=z.infer<typeof decisionSchema>;
export function readEmergencyReapproval(raw:unknown):EmergencyReapprovalDecision|null{
    const p=decisionSchema.safeParse(raw);return p.success&&p.data.expiresAt>p.data.requestedAt&&p.data.expiresAt-p.data.requestedAt<=120000?p.data:null;
}
/** Canonical, exact and domain-separated signature. Hash commitments avoid
 * putting email, password hash or evidence records into the control DB. */
export function emergencyReapprovalBytes(raw:unknown){
    const d=readEmergencyReapproval(raw);if(!d)throw new Error('Invalid reapproval decision');
    return canonicalEmergencyReapproval(d);
}
export function reapprovalDigest(d:EmergencyReapprovalDecision){return createHash('sha256').update(emergencyReapprovalBytes(d)).digest('hex');}
export function reapprovalCommitment(decisionId:string,kind:'email'|'fresh-credential',value:string){
    return createHash('sha256').update(JSON.stringify(['MRNODE_EMERGENCY_REAPPROVAL_COMMITMENT_V1',decisionId,kind,value])).digest('hex');
}
export function verifyReapprovalSignature(raw:unknown,signature:unknown,key:KeyObject|string,fingerprint:string,now=Date.now()){
    const d=readEmergencyReapproval(raw);
    if(!d||d.requestedAt>now||d.expiresAt<=now||typeof signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(signature))return null;
    try{
        const pk=typeof key==='string'?createPublicKey(key):key,sig=Buffer.from(signature,'base64');
        return sig.toString('base64')===signature&&ownerRecoveryKeyFingerprint(pk)===fingerprint&&verify(null,emergencyReapprovalBytes(d),pk,sig)?d:null;
    }catch{return null;}
}
/** Supplied by an isolated verified-identity/authority operator, not the
 * browser or restored database. Confirm both actual current individual
 * (not just mailbox ownership) and current authority for the exact company.
 * Evidence stays in the independent custody process, not MRNode. */
const evidenceSchema=z.object({decisionId:uuid,decisionDigest:hash,evidenceDigest:hash,checkedAtMs:z.number().int().positive(),
    currentIdentityVerified:z.literal(true),companyAuthorityVerified:z.boolean()}).strict();
export type IndependentReapprovalEvidence=z.infer<typeof evidenceSchema>;
export type SignedIndependentReapprovalEvidence={evidence:IndependentReapprovalEvidence;signature:string};
export function reapprovalEvidenceBytes(raw:unknown){
    const e=evidenceSchema.parse(raw);
    return canonicalEmergencyEvidence(e);
}
export function verifyIndependentReapprovalEvidence(d:EmergencyReapprovalDecision,raw:unknown,key:KeyObject|string,now=Date.now()){
    const p=z.object({evidence:evidenceSchema,signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/)}).strict().safeParse(raw);
    if(!p.success||!matchesReapprovalEvidence(d,p.data.evidence,now))return null;
    try{
        const pub=typeof key==='string'?createPublicKey(key):key,fp=ownerRecoveryKeyFingerprint(pub),sig=Buffer.from(p.data.signature,'base64');
        const bytes=reapprovalEvidenceBytes(p.data.evidence);
        if(sig.toString('base64')!==p.data.signature||!verify(null,bytes,pub,sig))return null;
        return {fingerprint:fp,receiptDigest:createHash('sha256').update(bytes).update(sig).digest('hex')};
    }catch{return null;}
}
export function matchesReapprovalEvidence(d:EmergencyReapprovalDecision,e:IndependentReapprovalEvidence|null,now=Date.now()){
    return !!e&&e.decisionId===d.decisionId&&e.decisionDigest===reapprovalDigest(d)&&e.evidenceDigest===d.evidenceDigest&&
        Number.isSafeInteger(e.checkedAtMs)&&e.checkedAtMs<=now&&now-e.checkedAtMs<=120000&&e.currentIdentityVerified===true&&
        e.companyAuthorityVerified===(d.kind==='company-access')&&d.expiresAt>now;
}
