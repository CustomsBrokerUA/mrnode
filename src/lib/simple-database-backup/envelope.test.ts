import { createHash,generateKeyPairSync,sign } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe,it,expect } from 'vitest';
import { stageVerifiedDatabaseBackup } from './envelope-validator.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const cipher=Buffer.from('age-encryption.org/v1\nsynthetic ciphertext only');
const sig=sign(null,Buffer.concat([Buffer.from('MRNODE-DB-BACKUP/v1\0'),createHash('sha256').update(cipher).digest()]),privateKey);
const bytes=Buffer.concat([Buffer.from('MRNODE01'),sig,cipher]);
describe('backup envelope file checks',()=>{
    it('accepts exact signed encrypted envelope',async()=>{const v=await stageVerifiedDatabaseBackup(Readable.from([bytes]),{trustedSigner:publicKey});try{expect(v.bytes).toBe(bytes.length);expect(v.status).toBe('verified_encrypted_envelope');}finally{await v.release();}});
    it('rejects altered ciphertext',async()=>{const b=Buffer.from(bytes);b[b.length-1]^=1;await expect(stageVerifiedDatabaseBackup(Readable.from([b]),{trustedSigner:publicKey})).rejects.toThrow();});
    it('rejects wrong public key',async()=>{const k=generateKeyPairSync('ed25519').publicKey;await expect(stageVerifiedDatabaseBackup(Readable.from([bytes]),{trustedSigner:k})).rejects.toThrow();});
    it('rejects truncation',async()=>await expect(stageVerifiedDatabaseBackup(Readable.from([bytes.subarray(0,72)]),{trustedSigner:publicKey})).rejects.toThrow());
});
