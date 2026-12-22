// @vitest-environment node
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {publicKeyFingerprint,signOfflineRestorePlan,verifyOfflineRestorePlan} from './offline-restore-plan.mjs';

function fixture(){
 const operator=generateKeyPairSync('ed25519'),archive=generateKeyPairSync('ed25519');
 const restoreId=randomUUID(),suffix=restoreId.replace(/-/g,'').slice(0,16),now=Date.now();
 const plan={installationId:randomUUID(),receiptId:randomUUID(),catalogRevision:5,restoreId,
    ciphertextSha256:'a'.repeat(64),archiveSignerSha256:publicKeyFingerprint(archive.publicKey),
    sourceResource:'source-resource',sourceHost:'source.invalid',targetResource:'target-resource',
    targetUrl:`postgresql://mrnode_restore_role_${suffix}:fixture-only@target.invalid/mrnode_restore_${suffix}?sslmode=verify-full`,
    caSha256:'b'.repeat(64),issuedAt:now,expiresAt:now+600000};
 return {operator,archive,plan};
}
it('binds the owner helper to a distinct dedicated target and pinned keys',()=>{
 const f=fixture(),signed=signOfflineRestorePlan(f.plan,f.operator.privateKey);
 expect(verifyOfflineRestorePlan(signed,f.operator.publicKey,f.archive.publicKey).target.host).toBe('target.invalid');
 expect(()=>verifyOfflineRestorePlan({...signed,targetUrl:signed.targetUrl.replace('target.invalid','evil.invalid')},f.operator.publicKey,f.archive.publicKey)).toThrow();
 expect(()=>verifyOfflineRestorePlan(signed,f.archive.publicKey,f.archive.publicKey)).toThrow();
 expect(()=>verifyOfflineRestorePlan(signed,f.operator.publicKey,generateKeyPairSync('ed25519').publicKey)).toThrow();
 expect(()=>verifyOfflineRestorePlan(signed,f.operator.publicKey,f.archive.publicKey,signed.expiresAt)).toThrow();
});
it('refuses same source, ordinary database, override query, unbounded validity or wrong restore ID even with a signing key',()=>{
 const f=fixture();
 for(const patch of [
    {targetResource:f.plan.sourceResource},
    {targetUrl:f.plan.targetUrl.replace('target.invalid','source.invalid')},
    {targetUrl:f.plan.targetUrl.replace(/mrnode_restore_[0-9a-f]{16}\?/, 'ordinary?')},
    {targetUrl:f.plan.targetUrl+'&host=source.invalid'},
    {targetUrl:f.plan.targetUrl.replace('verify-full','require')},
    {restoreId:randomUUID()},{expiresAt:f.plan.issuedAt+60*60*1000},
 ]){
    expect(()=>signOfflineRestorePlan({...f.plan,...patch},f.operator.privateKey)).toThrow();
 }
});
