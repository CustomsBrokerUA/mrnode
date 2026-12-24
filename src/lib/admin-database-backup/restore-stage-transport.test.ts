// @vitest-environment node
import {createHash,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {mkdtemp,mkdir,readdir,rm,utimes} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {createRestoreStageClient,createRestoreStageOperator,sweepExpiredRestoreStages} from './restore-stage-transport';

const installationId=randomUUID(),receiptId=randomUUID(),claim={receiptId,catalogRevision:5};
const token='fixture-only-restore-token-0123456789abcdef';
function envelope(key:ReturnType<typeof generateKeyPairSync>['privateKey']){
    const payload=Buffer.from('age-encryption.org/v1\nsynthetic-ciphertext-fixture');
    const hash=createHash('sha256').update(payload).digest();
    const signature=sign(null,Buffer.concat([Buffer.from('MRNODE-DB-BACKUP/v1\0'),hash]),key);
    return Buffer.concat([Buffer.from('MRNODE01'),signature,payload]);
}
it('independent operator verifies and stages signed encrypted bytes, returns a bound receipt, discards without any key upload',async()=>{
    const root=await mkdtemp(join(tmpdir(),'mrnode-stage-qa-'));
    const archive=generateKeyPairSync('ed25519'),operator=generateKeyPairSync('ed25519');
    const readClaim=vi.fn(async()=>({expiresAt:new Date(Date.now()+60000).toISOString()}));
    const server=createRestoreStageOperator({installationId,callerToken:token,stagingRoot:root,
        trustedArchiveSigner:archive.publicKey,proofPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),readClaim});
    const client=createRestoreStageClient({installationId,operatorOrigin:'https://operator.invalid',callerToken:token,
        operatorPublicKey:operator.publicKey.export({type:'spki',format:'pem'}).toString(),
        fetchImpl:(url,init)=>server.handle(new Request(url,init))});
    const bytes=envelope(archive.privateKey);
    try{
        const result=await client(claim,new Response(Uint8Array.from(bytes)).body!,bytes.length,new AbortController().signal);
        expect(result?.proof).toEqual({receiptId,ciphertextSha256:createHash('sha256').update(bytes.subarray(72)).digest('hex'),archiveBytes:bytes.length});
        expect(readClaim).toHaveBeenCalledTimes(2);
        expect((await readdir(root)).length).toBe(1);
        await result!.discard();
        expect(await readdir(root)).toEqual([]);
        const tampered=Buffer.from(bytes);tampered[tampered.length-1]^=1;
        expect(await client(claim,new Response(Uint8Array.from(tampered)).body!,tampered.length,new AbortController().signal)).toBeNull();
        expect(await readdir(root)).toEqual([]);
    }finally{await server.close();await rm(root,{recursive:true,force:true});}
});
it('refuses expired or wrong proof slot without retaining a file',async()=>{
    const root=await mkdtemp(join(tmpdir(),'mrnode-stage-qa-'));
    const archive=generateKeyPairSync('ed25519'),operator=generateKeyPairSync('ed25519');
    const server=createRestoreStageOperator({installationId,callerToken:token,stagingRoot:root,
        trustedArchiveSigner:archive.publicKey,proofPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),readClaim:async()=>null});
    const client=createRestoreStageClient({installationId,operatorOrigin:'https://operator.invalid',callerToken:token,
        operatorPublicKey:operator.publicKey.export({type:'spki',format:'pem'}).toString(),fetchImpl:(url,init)=>server.handle(new Request(url,init))});
    const bytes=envelope(archive.privateKey);
    try{
        expect(await client(claim,new Response(Uint8Array.from(bytes)).body!,bytes.length,new AbortController().signal)).toBeNull();
        expect(await readdir(root)).toEqual([]);
    }finally{await server.close();await rm(root,{recursive:true,force:true});}
});

it('sweeps only expired operator-owned stage directories after restart',async()=>{
    const root=await mkdtemp(join(tmpdir(),'mrnode-stage-sweep-'));
    try{
        for(const name of ['mrnode-backup-upload-ABC123','mrnode-backup-upload-FRESH1','unrelated'])await mkdir(join(root,name),{mode:0o700});
        const past=new Date(Date.now()-13*60*1000);
        await utimes(join(root,'mrnode-backup-upload-ABC123'),past,past);
        await utimes(join(root,'unrelated'),past,past);
        await sweepExpiredRestoreStages(root);
        expect((await readdir(root)).sort()).toEqual(['mrnode-backup-upload-FRESH1','unrelated']);
    }finally{await rm(root,{recursive:true,force:true});}
});
