#!/usr/bin/env node
// Offline MRNode owner proof utility. Never uploads, logs or returns a private
// key. No network calls; only explicit file writes to new paths.
import {generateKeyPairSync,createPrivateKey,randomBytes,sign} from 'node:crypto';
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,hex=/^[a-f0-9]{64}$/;
const allowed=new Set(['inspect','prepare-isolated']);
function valid(condition){if(!condition)throw new Error('Offline owner command not valid');}
async function writeNew(path,body){await writeFile(path,body,{flag:'wx',mode:0o600});}
async function keyAt(path){
    const info=await lstat(path);
    valid(info.isFile()&&!info.isSymbolicLink()&&info.size<=4096);
    if(process.platform!=='win32')valid((info.mode&0o077)===0);
    const key=createPrivateKey(await readFile(path));valid(key.asymmetricKeyType==='ed25519');return key;
}
export async function generateOfflineOwnerIdentity(privatePath,publicPath){
    valid(privatePath!==publicPath);
    const keys=generateKeyPairSync('ed25519');
    await writeNew(privatePath,keys.privateKey.export({type:'pkcs8',format:'pem'}));
    await writeNew(publicPath,keys.publicKey.export({type:'spki',format:'pem'}));
}
export async function signOfflineOwnerIssue({privatePath,installationId,purpose,outputPath}){
    valid(uuid.test(installationId)&&allowed.has(purpose)&&privatePath!==outputPath);
    const key=await keyAt(privatePath);
    const request={installationId,purpose,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
    const bytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_ISSUE_V1',request.installationId,request.purpose,request.nonce,request.requestedAt]));
    await writeNew(outputPath,JSON.stringify({request,signature:sign(null,bytes,key).toString('base64')}));
}
export async function signOfflineOwnerChallenge({privatePath,challengePath,installationId,purpose,outputPath}){
    valid(uuid.test(installationId)&&allowed.has(purpose)&&privatePath!==outputPath&&challengePath!==outputPath);
    const key=await keyAt(privatePath),info=await lstat(challengePath);
    valid(info.isFile()&&!info.isSymbolicLink()&&info.size<=4096);
    const c=JSON.parse(await readFile(challengePath,'utf8'));
    valid(Object.keys(c).sort().join(',')==='catalogRevision,challengeId,expiresAt,installationId,keyGeneration,nonce,purpose'&&
        c.installationId===installationId&&c.purpose===purpose&&uuid.test(c.challengeId)&&hex.test(c.nonce)&&
        Number.isSafeInteger(c.keyGeneration)&&c.keyGeneration>0&&c.keyGeneration<=2147483647&&Number.isSafeInteger(c.catalogRevision)&&c.catalogRevision>=0&&c.catalogRevision<=2147483647&&
        Number.isSafeInteger(c.expiresAt)&&c.expiresAt>Date.now()&&c.expiresAt-Date.now()<=120000);
    const bytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_V1',c.installationId,c.challengeId,c.keyGeneration,c.catalogRevision,c.purpose,c.nonce,c.expiresAt]));
    await writeNew(outputPath,JSON.stringify({challenge:c,signature:sign(null,bytes,key).toString('base64')}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
    try{
        const [command,...args]=process.argv.slice(2);
        if(command==='generate'&&args.length===2)await generateOfflineOwnerIdentity(...args);
        else if(command==='issue'&&args.length===4)await signOfflineOwnerIssue({privatePath:args[0],installationId:args[1],purpose:args[2],outputPath:args[3]});
        else if(command==='challenge'&&args.length===5)await signOfflineOwnerChallenge({privatePath:args[0],challengePath:args[1],installationId:args[2],purpose:args[3],outputPath:args[4]});
        else throw new Error('Invalid command');
        process.stdout.write('Offline owner file saved. Keep the private key offline.\n');
    }catch{process.stderr.write('Offline owner command failed; check exact arguments and file permissions. No private key was sent.\n');process.exitCode=1;}
}
