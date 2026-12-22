// @vitest-environment node
import {expect,it} from 'vitest';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createPublicKey,randomUUID,randomBytes,verify} from 'node:crypto';
import {generateOfflineOwnerIdentity,signOfflineOwnerIssue,signOfflineOwnerChallenge} from '../../../scripts/mrnode-offline-owner.mjs';
import {ownerRecoveryIssueBytes,ownerRecoveryBytes} from './offline-owner-recovery';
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
