// Shared Node CLI/server canonical formatting. No secrets or network.
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,hash=/^[a-f0-9]{64}$/,id=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const common=['installationId','restoreId','receiptId','claimId','decisionId','catalogRevision','keyGeneration','quarantineDigest','evidenceDigest','accountId','requestedAt','expiresAt','kind'];
const rev=n=>Number.isSafeInteger(n)&&n>=0&&n<=2147483647;
const exact=(raw,keys)=>raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).sort().join(',')===keys.sort().join(',');
export function canonicalEmergencyReapproval(d){
    const grant=d?.kind==='company-access';
    if(!exact(d,[...common,...(grant?['companyId','role','accountApprovalId']:['emailCommitment','credentialCommitment'])])||
        !['account','owner-account','company-access'].includes(d.kind)||
        ![d.installationId,d.restoreId,d.receiptId,d.claimId,d.decisionId].every(v=>typeof v==='string'&&uuid.test(v))||!rev(d.catalogRevision)||!rev(d.keyGeneration)||d.keyGeneration===0||
        ![d.quarantineDigest,d.evidenceDigest].every(v=>typeof v==='string'&&hash.test(v))||typeof d.accountId!=='string'||!id.test(d.accountId)||
        !Number.isSafeInteger(d.requestedAt)||d.requestedAt<=0||!Number.isSafeInteger(d.expiresAt)||d.expiresAt<=d.requestedAt||d.expiresAt-d.requestedAt>120000||
        (grant?(typeof d.companyId!=='string'||!id.test(d.companyId)||typeof d.accountApprovalId!=='string'||!uuid.test(d.accountApprovalId)||!['OWNER','MEMBER','VIEWER'].includes(d.role)):
            ![d.emailCommitment,d.credentialCommitment].every(v=>typeof v==='string'&&hash.test(v))))throw new Error('Invalid emergency reapproval decision');
    return Buffer.from(JSON.stringify(['MRNODE_EMERGENCY_REAPPROVAL_V1',d.installationId,d.restoreId,d.receiptId,d.claimId,d.decisionId,d.catalogRevision,d.keyGeneration,
        d.quarantineDigest,d.evidenceDigest,d.accountId,d.requestedAt,d.expiresAt,d.kind,
        ...(grant?[d.companyId,d.role,d.accountApprovalId]:[d.emailCommitment,d.credentialCommitment])]),'utf8');
}
export function canonicalEmergencyEvidence(e){
    if(!exact(e,['decisionId','decisionDigest','evidenceDigest','checkedAtMs','currentIdentityVerified','companyAuthorityVerified'])||
        typeof e.decisionId!=='string'||!uuid.test(e.decisionId)||![e.decisionDigest,e.evidenceDigest].every(v=>typeof v==='string'&&hash.test(v))||
        !Number.isSafeInteger(e.checkedAtMs)||e.checkedAtMs<=0||e.currentIdentityVerified!==true||typeof e.companyAuthorityVerified!=='boolean')throw new Error('Invalid emergency proof receipt');
    return Buffer.from(JSON.stringify(['MRNODE_EMERGENCY_CURRENT_IDENTITY_EVIDENCE_V1',e.decisionId,e.decisionDigest,e.evidenceDigest,e.checkedAtMs,
        e.currentIdentityVerified,e.companyAuthorityVerified]),'utf8');
}
