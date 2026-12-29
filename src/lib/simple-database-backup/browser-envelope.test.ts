import {createHash,generateKeyPairSync,sign,webcrypto} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {verifyBrowserBackup,MAX_BROWSER_BACKUP_BYTES} from './browser-envelope';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const pub=publicKey.export({type:'spki',format:'der'}).toString('base64');
const cipher=Buffer.from('age-encryption.org/v1\nfictional ciphertext');
const hash=createHash('sha256').update(cipher).digest();
const data=Buffer.concat([Buffer.from('MRNODE01'),sign(null,Buffer.concat([Buffer.from('MRNODE-DB-BACKUP/v1\0'),hash]),privateKey),cipher]);
const file=(b:Buffer)=>({size:b.length,arrayBuffer:async()=>Uint8Array.from(b).buffer});
describe('browser backup preflight',()=>{
 it('validates exact signed file',async()=>expect(await verifyBrowserBackup(file(data),pub,webcrypto.subtle as SubtleCrypto)).toEqual({bytes:data.length,ciphertextSha256:hash.toString('hex')}));
 it('rejects altered data and wrong public key',async()=>{
  const changed=Buffer.from(data);changed[changed.length-1]^=1;
  await expect(verifyBrowserBackup(file(changed),pub,webcrypto.subtle as SubtleCrypto)).rejects.toThrow();
  await expect(verifyBrowserBackup(file(data),generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'der'}).toString('base64'),webcrypto.subtle as SubtleCrypto)).rejects.toThrow();
 });
 it('rejects oversized before reading',async()=>{const arrayBuffer=vi.fn();await expect(verifyBrowserBackup({size:MAX_BROWSER_BACKUP_BYTES+1,arrayBuffer},pub,webcrypto.subtle as SubtleCrypto)).rejects.toThrow();expect(arrayBuffer).not.toHaveBeenCalled();});
});
