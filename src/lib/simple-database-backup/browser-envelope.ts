// Browser-only preflight; no file bytes go to the public app server.
const magic=new TextEncoder().encode('MRNODE01'), prefix=new TextEncoder().encode('age-encryption.org/v1\n'),context=new TextEncoder().encode('MRNODE-DB-BACKUP/v1\0');
export const MAX_BROWSER_BACKUP_BYTES=256*1024*1024;
export type BrowserBackupProof={bytes:number;ciphertextSha256:string};
const matches=(bytes:Uint8Array,offset:number,expected:Uint8Array)=>expected.every((b,i)=>bytes[offset+i]===b);
export async function verifyBrowserBackup(file:Pick<File,'size'|'arrayBuffer'>,signerSpki:string,subtle=globalThis.crypto?.subtle):Promise<BrowserBackupProof>{
    if(!subtle||!Number.isSafeInteger(file.size)||file.size<=72+prefix.length||file.size>MAX_BROWSER_BACKUP_BYTES)throw Error('invalid_size');
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(bytes.length!==file.size||!matches(bytes,0,magic)||!matches(bytes,72,prefix))throw Error('invalid_format');
    const key=await subtle.importKey('spki',Uint8Array.from(atob(signerSpki),c=>c.charCodeAt(0)),'Ed25519',false,['verify']);
    const hash=new Uint8Array(await subtle.digest('SHA-256',bytes.subarray(72)));
    const message=new Uint8Array(context.length+hash.length);message.set(context);message.set(hash,context.length);
    if(!await subtle.verify('Ed25519',key,bytes.subarray(8,72),message))throw Error('invalid_signature');
    return {bytes:bytes.length,ciphertextSha256:Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')};
}
