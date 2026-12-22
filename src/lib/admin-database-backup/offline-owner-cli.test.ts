// @vitest-environment node
import {expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPublicKey,randomUUID,randomBytes,verify} from 'node:crypto';
import {generateOfflineOwnerIdentity,signOfflineOwnerIssue,signOfflineOwnerChallenge,signEmergencyReapprovalFile} from '../../../scripts/mrnode-offline-owner.mjs';
import {ownerRecoveryIssueBytes,ownerRecoveryBytes} from './offline-owner-recovery';
import {emergencyReapprovalBytes,reapprovalEvidenceBytes,verifyIndependentReapprovalEvidence,reapprovalCommitment} from './emergency-reapproval-policy';
it('creates owner key locally, only signs exact selected purpose and refuses overwrite',async()=>{
    const root=await mkdtemp(join(tmpdir(),'offline-owner-fixture-'));
    try{
        const priv=join(root,'private.pem'),pub=join(root,'public.pem'),issue=join(root,'issue.json'),challenge=join(root,'challenge.json'),result=join(root,'proof.json');
        await generateOfflineOwnerIdentity(priv,pub);
        await expect(generateOfflineOwnerIdentity(priv,pub)).rejects.toThrow();
        const key=createPublicKey(await readFile(pub)),installationId=randomUUID();
        await signOfflineOwnerIssue({privatePath:priv,installationId,purpose:'inspect',outputPath:issue});
        const request=JSON.parse(await readFile(issue,'utf8'));
        expect(verify(null,ownerRecoveryIssueBytes(request.request),key,Buffer.from(request.signature,'base64'))).toBe(true);
        const c={installationId,challengeId:randomUUID(),keyGeneration:1,catalogRevision:3,purpose:'inspect',receiptId:null,nonce:randomBytes(32).toString('hex'),expiresAt:Date.now()+45000};
        await writeFile(challenge,JSON.stringify(c));
        await expect(signOfflineOwnerChallenge({privatePath:priv,challengePath:challenge,installationId,purpose:'prepare-isolated',outputPath:result})).rejects.toThrow();
        await signOfflineOwnerChallenge({privatePath:priv,challengePath:challenge,installationId,purpose:'inspect',outputPath:result});
        const signed=JSON.parse(await readFile(result,'utf8'));expect(verify(null,ownerRecoveryBytes(signed.challenge),key,Buffer.from(signed.signature,'base64'))).toBe(true);
        expect(JSON.stringify(signed)).not.toContain('PRIVATE KEY');
    }finally{await rm(root,{recursive:true,force:true});}
});
it('binds emergency quarantine to its exact receipt; missing receipt is not a signed request',async()=>{
    const root=await mkdtemp(join(tmpdir(),'offline-quarantine-cli-'));
    try{
        const priv=join(root,'private.pem'),pub=join(root,'public.pem'),out=join(root,'quarantine.json');
        await generateOfflineOwnerIdentity(priv,pub);const installationId=randomUUID(),receiptId=randomUUID();
        await expect(signOfflineOwnerIssue({privatePath:priv,installationId,purpose:'quarantine-isolated',outputPath:out})).rejects.toThrow();
        await signOfflineOwnerIssue({privatePath:priv,installationId,purpose:'quarantine-isolated',receiptId,outputPath:out});
        const data=JSON.parse(await readFile(out,'utf8')),key=createPublicKey(await readFile(pub));
        expect(verify(null,ownerRecoveryIssueBytes(data.request),key,Buffer.from(data.signature,'base64'))).toBe(true);
        expect(verify(null,ownerRecoveryIssueBytes({...data.request,receiptId:randomUUID()}),key,Buffer.from(data.signature,'base64'))).toBe(false);
    }finally{await rm(root,{recursive:true,force:true});}
});

it('signs reapproval and separate verifier evidence only for the exact reviewed offline scope',async()=>{
    const root=await mkdtemp(join(tmpdir(),'offline-reapproval-cli-'));
    try{
        const priv=join(root,'owner.pem'),pub=join(root,'owner.pub'),verifier=join(root,'verifier.pem'),verifierPub=join(root,'verifier.pub'),
            plan=join(root,'decision.json'),out=join(root,'owner-signed.json'),attestation=join(root,'verified-evidence.json');
        await generateOfflineOwnerIdentity(priv,pub);await generateOfflineOwnerIdentity(verifier,verifierPub);
        const now=Date.now(),decisionId=randomUUID(),d={installationId:randomUUID(),restoreId:randomUUID(),receiptId:randomUUID(),claimId:randomUUID(),decisionId,
            catalogRevision:2,keyGeneration:1,quarantineDigest:'a'.repeat(64),evidenceDigest:'b'.repeat(64),accountId:'synthetic-user',kind:'company-access' as const,
            companyId:'synthetic-company',role:'VIEWER' as const,accountApprovalId:randomUUID(),requestedAt:now-100,expiresAt:now+110000};
        await writeFile(plan,JSON.stringify(d));
        const args={privatePath:priv,decisionPath:plan,installationId:d.installationId,receiptId:d.receiptId,accountId:d.accountId,kind:d.kind,evidenceDigest:d.evidenceDigest,outputPath:out,
            companyId:d.companyId,role:d.role};
        await expect(signEmergencyReapprovalFile({...args,role:'OWNER'})).rejects.toThrow();
        await expect(signEmergencyReapprovalFile({...args,companyId:'different-company'})).rejects.toThrow();
        await expect(signEmergencyReapprovalFile({...args,evidenceDigest:'c'.repeat(64)})).rejects.toThrow();
        await signEmergencyReapprovalFile(args);
        await expect(signEmergencyReapprovalFile(args)).rejects.toThrow();
        const signed=JSON.parse(await readFile(out,'utf8')),ownerKey=createPublicKey(await readFile(pub));
        expect(verify(null,emergencyReapprovalBytes(signed.decision),ownerKey,Buffer.from(signed.signature,'base64'))).toBe(true);
        await signEmergencyReapprovalFile({...args,privatePath:verifier,outputPath:attestation,attest:true});
        const evidence=JSON.parse(await readFile(attestation,'utf8')),verifierKey=createPublicKey(await readFile(verifierPub));
        expect(verify(null,reapprovalEvidenceBytes(evidence.evidence),verifierKey,Buffer.from(evidence.signature,'base64'))).toBe(true);
        expect(verifyIndependentReapprovalEvidence(d,evidence,verifierKey)).not.toBeNull();
        expect(verifyIndependentReapprovalEvidence(d,evidence,ownerKey)).toBeNull();
        expect(verifyIndependentReapprovalEvidence({...d,role:'OWNER'},evidence,verifierKey)).toBeNull();
        expect(reapprovalCommitment(decisionId,'email','synthetic@example.invalid')).not.toContain('synthetic');
    }finally{await rm(root,{recursive:true,force:true});}
});
