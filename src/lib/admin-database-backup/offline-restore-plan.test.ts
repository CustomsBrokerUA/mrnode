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

it('supports exact separately provisioned Neon identities and binds their hosts',()=>{
 const f=fixture(),sourceResource='neon:synthetic-source:br-source:ep-source:123',targetResource='neon:synthetic-target:br-target:ep-target:456';
 const plan={...f.plan,sourceResource,sourceHost:'ep-source.c-9.eu-central-1.aws.neon.tech',targetResource,targetUrl:f.plan.targetUrl.replace('target.invalid','ep-target.c-10.eu-central-1.aws.neon.tech')};
 const signed=signOfflineRestorePlan(plan,f.operator.privateKey);
 expect(verifyOfflineRestorePlan(signed,f.operator.publicKey,f.archive.publicKey).target.host).toBe('ep-target.c-10.eu-central-1.aws.neon.tech');
 for(const patch of [
    {targetResource:'neon:synthetic-source:br-target:ep-target:456'},
    {targetResource:'neon:synthetic-target:br-target:ep-target:0'},
    {targetResource:'neon:synthetic-target:br-target:ep-target:0456'},
    {targetResource:'neon:synthetic-target:br-target:ep-target:9007199254740992'},
    {targetResource:'neon:synthetic-target:br-target:ep-target:456:extra'},
    {targetResource:'other:arbitrary'},
    {targetUrl:plan.targetUrl.replace('ep-target.','ep-incorrect.')},
    {sourceHost:'ep-incorrect.c-9.eu-central-1.aws.neon.tech'},
    {targetUrl:plan.targetUrl.replace('ep-target.','ep-target-pooler.')},
    {targetUrl:plan.targetUrl.replace('aws.neon.tech','evil.invalid')},
 ])expect(()=>signOfflineRestorePlan({...plan,...patch},f.operator.privateKey)).toThrow();
});
