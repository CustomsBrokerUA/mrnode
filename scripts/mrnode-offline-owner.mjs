#!/usr/bin/env node
// Offline MRNode owner proof utility. Never uploads, logs or returns a private
// key. No network calls; only explicit file writes to new paths.
import {generateKeyPairSync,createPrivateKey,createPublicKey,createHash,randomBytes,sign} from 'node:crypto';
import {readFile,writeFile,lstat} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {createReadStream} from 'node:fs';
import {Readable} from 'node:stream';
import {canonicalEmergencyRelease,canonicalEmergencyProviderRelease} from '../src/lib/admin-database-backup/emergency-release-canonical.mjs';
import {canonicalEmergencyReapproval,canonicalEmergencyEvidence} from '../src/lib/admin-database-backup/emergency-reapproval-canonical.mjs';
import {verifyOfflineRestorePlan} from '../src/lib/admin-database-backup/offline-restore-plan.mjs';
import {distinctRecoveryProviderResources} from '../src/lib/admin-database-backup/provider-resource-id.mjs';
import {createOwnerPrivateFolder,readOwnerPrivateFile,writeOwnerPrivateFile,assertOwnerPrivateDestination} from './owner-private-storage.mjs';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,hex=/^[a-f0-9]{64}$/;
const allowed=new Set(['inspect','stage-archive','prepare-isolated','quarantine-isolated']);
function valid(condition){if(!condition)throw new Error('Offline owner command not valid');}
async function writeNew(path,body){await writeFile(path,body,{flag:'wx',mode:0o600});}
async function keyAt(path){
    const bytes=await readOwnerPrivateFile(path,4096);
    try{const key=createPrivateKey(bytes);valid(key.asymmetricKeyType==='ed25519');return key;}finally{bytes.fill(0);}
}
export async function generateOfflineOwnerIdentity(privatePath,publicPath){
    valid(privatePath!==publicPath);
    const keys=generateKeyPairSync('ed25519');
    const secret=Buffer.from(keys.privateKey.export({type:'pkcs8',format:'pem'}));
    try{await writeOwnerPrivateFile(privatePath,secret);}finally{secret.fill(0);}
    await writeNew(publicPath,keys.publicKey.export({type:'spki',format:'pem'}));
}
/** @param {{privatePath:string, installationId:string, purpose:string, receiptId?:string|null, outputPath:string}} args */
export async function signOfflineOwnerIssue({privatePath,installationId,purpose,receiptId=null,outputPath}){
    valid(uuid.test(installationId)&&allowed.has(purpose)&&privatePath!==outputPath&&(['prepare-isolated','quarantine-isolated'].includes(purpose)?uuid.test(receiptId):receiptId===null));
    const key=await keyAt(privatePath);
    const request={installationId,purpose,receiptId,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
    const bytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_ISSUE_V1',request.installationId,request.purpose,request.receiptId,request.nonce,request.requestedAt]));
    await writeNew(outputPath,JSON.stringify({request,signature:sign(null,bytes,key).toString('base64')}));
}
/** @param {{privatePath:string, installationId:string, purpose:string, receiptId?:string|null, outputPath:string, challengePath:string}} args */
export async function signOfflineOwnerChallenge({privatePath,challengePath,installationId,purpose,receiptId=null,outputPath}){
    valid(uuid.test(installationId)&&allowed.has(purpose)&&privatePath!==outputPath&&challengePath!==outputPath&&(['prepare-isolated','quarantine-isolated'].includes(purpose)?uuid.test(receiptId):receiptId===null));
    const key=await keyAt(privatePath),info=await lstat(challengePath);
    valid(info.isFile()&&!info.isSymbolicLink()&&info.size<=4096);
    const c=JSON.parse(await readFile(challengePath,'utf8'));
    valid(Object.keys(c).sort().join(',')==='catalogRevision,challengeId,expiresAt,installationId,keyGeneration,nonce,purpose,receiptId'&&
        c.installationId===installationId&&c.purpose===purpose&&c.receiptId===receiptId&&uuid.test(c.challengeId)&&hex.test(c.nonce)&&
        Number.isSafeInteger(c.keyGeneration)&&c.keyGeneration>0&&c.keyGeneration<=2147483647&&Number.isSafeInteger(c.catalogRevision)&&c.catalogRevision>=0&&c.catalogRevision<=2147483647&&
        Number.isSafeInteger(c.expiresAt)&&c.expiresAt>Date.now()&&c.expiresAt-Date.now()<=120000);
    const bytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_V1',c.installationId,c.challengeId,c.keyGeneration,c.catalogRevision,c.purpose,c.receiptId,c.nonce,c.expiresAt]));
    await writeNew(outputPath,JSON.stringify({challenge:c,signature:sign(null,bytes,key).toString('base64')}));
}
async function boundedJson(response,max){
    valid(response.ok&&response.body);
    const reader=response.body.getReader(),chunks=[];let size=0;
    try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;valid(size<=max);chunks.push(part.value);}
        return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
    }finally{await reader.cancel().catch(()=>{});}
}
async function publicKeyAt(path){
    const info=await lstat(path);valid(info.isFile()&&!info.isSymbolicLink()&&info.size<=4096);
    const key=createPublicKey(await readFile(path));valid(key.type==='public'&&key.asymmetricKeyType==='ed25519');return key;
}
/** One explicit emergency command: sign locally, transfer only encrypted
 * archive to exact independently configured HTTPS gateway, receive the signed
 * plan. No AGE identity or Ed25519 private key is sent, no retry on failure. */
export async function requestOfflineRecoveryPlan({privatePath,archivePath,operatorOrigin,installationId,planPath,operatorPublicPath,archivePublicPath,fetchImpl=fetch}){
    const origin=new URL(operatorOrigin);
    valid(origin.protocol==='https:'&&origin.origin===operatorOrigin&&uuid.test(installationId)&&
        new Set([privatePath,archivePath,planPath,operatorPublicPath,archivePublicPath]).size===5);
    // Fail before any remote grant or upload if the returned credential plan
    // cannot be saved in owner-private storage. Recheck before actual write.
    await assertOwnerPrivateDestination(planPath);
    const archive=await lstat(archivePath);valid(archive.isFile()&&!archive.isSymbolicLink()&&archive.size>72&&archive.size<=256*1024*1024);
    const key=await keyAt(privatePath),operator=await publicKeyAt(operatorPublicPath),archiveSigner=await publicKeyAt(archivePublicPath);
    valid(!operator.equals(archiveSigner));
    const hash=createHash('sha256');let hashed=0;
    for await(const chunk of createReadStream(archivePath,{start:72})){hashed+=chunk.length;valid(hashed<=archive.size-72);hash.update(chunk);}
    valid(hashed===archive.size-72);
    const ciphertextSha256=hash.digest('hex');
    const base=origin.origin+'/internal/mrnode/offline-owner/';
    const post=async(path,body)=>fetchImpl(base+path,{method:'POST',redirect:'error',cache:'no-store',
        headers:{Origin:origin.origin,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(path==='authorize'?115000:15000)});
    const authorize=async(purpose,receiptId)=>{
        const request={installationId,purpose,receiptId,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
        const issueBytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_ISSUE_V1',installationId,purpose,receiptId,request.nonce,request.requestedAt]));
        const challenge=await boundedJson(await post('challenge',{request,signature:sign(null,issueBytes,key).toString('base64')}),4096);
        valid(Object.keys(challenge).sort().join(',')==='catalogRevision,challengeId,expiresAt,installationId,keyGeneration,nonce,purpose,receiptId'&&
            challenge.installationId===installationId&&challenge.purpose===purpose&&challenge.receiptId===receiptId&&uuid.test(challenge.challengeId)&&hex.test(challenge.nonce)&&
            Number.isSafeInteger(challenge.keyGeneration)&&challenge.keyGeneration>0&&Number.isSafeInteger(challenge.catalogRevision)&&challenge.catalogRevision>=0&&
            Number.isSafeInteger(challenge.expiresAt)&&challenge.expiresAt>Date.now()&&challenge.expiresAt-Date.now()<=120000);
        const bytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_V1',installationId,challenge.challengeId,challenge.keyGeneration,challenge.catalogRevision,purpose,receiptId,challenge.nonce,challenge.expiresAt]));
        return {response:await post('authorize',{challenge,signature:sign(null,bytes,key).toString('base64')}),challenge};
    };
    const stagedAuth=await authorize('stage-archive',null),grant=await boundedJson(stagedAuth.response,2048);
    valid(hex.test(grant.ticket)&&uuid.test(grant.receiptId)&&Date.parse(grant.expiresAt)>Date.now()&&Date.parse(grant.expiresAt)-Date.now()<=600000);
    const same=await lstat(archivePath);
    valid(same.isFile()&&!same.isSymbolicLink()&&same.size===archive.size&&same.mtimeMs===archive.mtimeMs);
    const body=Readable.toWeb(createReadStream(archivePath));
    const stage=await fetchImpl(base+'stage',{method:'POST',redirect:'error',cache:'no-store',headers:{Origin:origin.origin,'Content-Type':'application/octet-stream',
        'Content-Length':String(archive.size),Authorization:'Bearer '+grant.ticket},body,duplex:'half',signal:AbortSignal.timeout(120000)});
    const receipt=await boundedJson(stage,2048);
    valid(receipt.status==='verified'&&receipt.receiptId===grant.receiptId);
    const authorized=await authorize('prepare-isolated',grant.receiptId);
    valid(authorized.response.headers.get('Content-Disposition')==='attachment; filename="mrnode-restore-plan.json"');
    const plan=await boundedJson(authorized.response,8192);
    const verified=verifyOfflineRestorePlan(plan,operator,archiveSigner);
    valid(verified.installationId===installationId&&verified.receiptId===grant.receiptId&&verified.catalogRevision===authorized.challenge.catalogRevision&&verified.ciphertextSha256===ciphertextSha256);
    await writeOwnerPrivateFile(planPath,JSON.stringify(plan));
    return {restoreId:verified.restoreId};
}
/** Explicit owner-only emergency action after separate restore. Scope is the
 * exact receipt; it cannot activate a connection or grant access. */
export async function requestOfflineQuarantine({privatePath,operatorOrigin,installationId,receiptId,fetchImpl=fetch}){
    const origin=new URL(operatorOrigin);
    valid(origin.protocol==='https:'&&origin.origin===operatorOrigin&&uuid.test(installationId)&&uuid.test(receiptId));
    const key=await keyAt(privatePath),purpose='quarantine-isolated';
    const base=origin.origin+'/internal/mrnode/offline-owner/';
    const post=async(path,body)=>fetchImpl(base+path,{method:'POST',redirect:'error',cache:'no-store',
        headers:{Origin:origin.origin,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(path==='authorize'?115000:15000)});
    const request={installationId,purpose,receiptId,nonce:randomBytes(32).toString('hex'),requestedAt:Date.now()};
    const issueBytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_ISSUE_V1',installationId,purpose,receiptId,request.nonce,request.requestedAt]));
    const challenge=await boundedJson(await post('challenge',{request,signature:sign(null,issueBytes,key).toString('base64')}),4096);
    valid(Object.keys(challenge).sort().join(',')==='catalogRevision,challengeId,expiresAt,installationId,keyGeneration,nonce,purpose,receiptId'&&
        challenge.installationId===installationId&&challenge.purpose===purpose&&challenge.receiptId===receiptId&&uuid.test(challenge.challengeId)&&hex.test(challenge.nonce)&&
        Number.isSafeInteger(challenge.keyGeneration)&&challenge.keyGeneration>0&&Number.isSafeInteger(challenge.catalogRevision)&&challenge.catalogRevision>=0&&
        Number.isSafeInteger(challenge.expiresAt)&&challenge.expiresAt>Date.now()&&challenge.expiresAt-Date.now()<=120000);
    const bytes=Buffer.from(JSON.stringify(['MRNODE_OFFLINE_OWNER_V1',installationId,challenge.challengeId,challenge.keyGeneration,challenge.catalogRevision,purpose,receiptId,challenge.nonce,challenge.expiresAt]));
    const result=await boundedJson(await post('authorize',{challenge,signature:sign(null,bytes,key).toString('base64')}),2048);
    valid(Object.keys(result).sort().join(',')==='activeConnectionChanged,requiresReapproval,status'&&result.status==='quarantined'&&result.requiresReapproval===true&&result.activeConnectionChanged===false);
    return result;
}
/** Explicit local decision review. The originating operator must first
 * independently verify the real person's identity and (for a grant) current
 * company authority, record evidence outside the restored DB, and give the
 * exact evidence digest to the signer. The CLI does not certify those facts
 * itself. No passwords, tokens, emails or evidence bodies in output. */
/** @param {{privatePath:string,decisionPath:string,installationId:string,receiptId:string,accountId:string,kind:string,evidenceDigest:string,outputPath:string,companyId?:string|null,role?:string|null,attest?:boolean}} args */
export async function signEmergencyReapprovalFile({privatePath,decisionPath,installationId,receiptId,accountId,kind,evidenceDigest,outputPath,companyId=null,role=null,attest=false}){
    valid(new Set([privatePath,decisionPath,outputPath]).size===3&&uuid.test(installationId)&&uuid.test(receiptId)&&hex.test(evidenceDigest));
    const stat=await lstat(decisionPath);valid(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=8192);
    const d=JSON.parse(await readFile(decisionPath,'utf8'));
    const bytes=canonicalEmergencyReapproval(d);
    valid(d.installationId===installationId&&d.receiptId===receiptId&&d.accountId===accountId&&d.kind===kind&&d.evidenceDigest===evidenceDigest&&
        d.requestedAt<=Date.now()&&d.expiresAt>Date.now()&&(kind==='company-access'?d.companyId===companyId&&d.role===role:companyId===null&&role===null));
    const key=await keyAt(privatePath);
    if(attest){
        const evidence={decisionId:d.decisionId,decisionDigest:createHash('sha256').update(bytes).digest('hex'),evidenceDigest:d.evidenceDigest,
            checkedAtMs:Date.now(),currentIdentityVerified:true,companyAuthorityVerified:kind==='company-access'};
        await writeOwnerPrivateFile(outputPath,JSON.stringify({evidence,signature:sign(null,canonicalEmergencyEvidence(evidence),key).toString('base64')}));
    }else await writeOwnerPrivateFile(outputPath,JSON.stringify({decision:d,signature:sign(null,bytes,key).toString('base64')}));
}
/** Exact owner-reviewed emergency launch reservation. The provider attestor
 * must first positively verify source has been destroyed or fenced, separate
 * restorable new backup, target remains closed, workers stopped, and new
 * secret actually generated. No action is performed by signing these files. */
/** @param {{privatePath:string,manifestPath:string,installationId:string,receiptId:string,approvalDigest:string,sourceResource:string,targetResource:string,outputPath:string,providerFenceKind?:string|null}} args */
export async function signEmergencyReleaseFile({privatePath,manifestPath,installationId,receiptId,approvalDigest,sourceResource,targetResource,outputPath,providerFenceKind=null}){
    valid(new Set([privatePath,manifestPath,outputPath]).size===3&&uuid.test(installationId)&&uuid.test(receiptId)&&hex.test(approvalDigest));
    const stat=await lstat(manifestPath);valid(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=8192);
    const x=JSON.parse(await readFile(manifestPath,'utf8')),now=Date.now(),resource=/^[a-zA-Z0-9_/-]{1,128}$/;
    valid(Object.keys(x).sort().join(',')==='approvalDigest,catalogRevision,claimId,expiresAt,installationId,keyGeneration,newAuthSecretFingerprint,newBackupDigest,oldAuthSecretFingerprint,quarantineDigest,receiptId,releaseId,requestedAt,restoreId,sourceEntryId,sourceFenceDigest,sourceResource,targetEntryId,targetResource'&&
        x.installationId===installationId&&x.receiptId===receiptId&&x.approvalDigest===approvalDigest&&x.sourceResource===sourceResource&&x.targetResource===targetResource&&
        [x.releaseId,x.restoreId,x.claimId].every(v=>typeof v==='string'&&uuid.test(v))&&[x.sourceEntryId,x.targetEntryId].every(v=>typeof v==='string'&&resource.test(v))&&
        [x.quarantineDigest,x.sourceFenceDigest,x.newBackupDigest,x.oldAuthSecretFingerprint,x.newAuthSecretFingerprint].every(v=>typeof v==='string'&&hex.test(v))&&
        x.sourceEntryId!==x.targetEntryId&&distinctRecoveryProviderResources(x.sourceResource,x.targetResource)&&x.oldAuthSecretFingerprint!==x.newAuthSecretFingerprint&&
        Number.isSafeInteger(x.catalogRevision)&&x.catalogRevision>=0&&x.catalogRevision<=2147483647&&Number.isSafeInteger(x.keyGeneration)&&x.keyGeneration>0&&x.keyGeneration<=2147483647&&
        Number.isSafeInteger(x.requestedAt)&&x.requestedAt>0&&x.requestedAt<=now&&Number.isSafeInteger(x.expiresAt)&&x.expiresAt>now&&x.expiresAt-x.requestedAt<=120000);
    const bytes=canonicalEmergencyRelease(x),key=await keyAt(privatePath);
    if(providerFenceKind!==null){
        valid(['provider-confirmed-deletion','provider-roles-and-traffic-fenced'].includes(providerFenceKind));
        const evidence={releaseDigest:createHash('sha256').update(bytes).digest('hex'),sourceResource:x.sourceResource,targetResource:x.targetResource,sourceFenceDigest:x.sourceFenceDigest,
            sourceFenceKind:providerFenceKind,oldSourceWritesImpossible:true,newBackupDigest:x.newBackupDigest,separateBackupRestorable:true,
            oldAuthSecretFingerprint:x.oldAuthSecretFingerprint,newAuthSecretFingerprint:x.newAuthSecretFingerprint,freshSecretPrepared:true,targetNetworkClosed:true,workersStopped:true,checkedAtMs:Date.now()};
        await writeOwnerPrivateFile(outputPath,JSON.stringify({evidence,signature:sign(null,canonicalEmergencyProviderRelease(evidence),key).toString('base64')}));
    }else await writeOwnerPrivateFile(outputPath,JSON.stringify({manifest:x,signature:sign(null,bytes,key).toString('base64')}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
    try{
        const [command,...args]=process.argv.slice(2);
        if(command==='prepare-folder'&&args.length===1){
            await createOwnerPrivateFolder(args[0]);
            process.stdout.write('Private local recovery folder created. Keep keys offline.\n');
        } else if(command==='generate'&&args.length===2)await generateOfflineOwnerIdentity(...args);
        else if(command==='issue'&&(args.length===4||args.length===5))await signOfflineOwnerIssue({privatePath:args[0],installationId:args[1],purpose:args[2],outputPath:args[3],receiptId:args[4]??null});
        else if(command==='challenge'&&(args.length===5||args.length===6))await signOfflineOwnerChallenge({privatePath:args[0],challengePath:args[1],installationId:args[2],purpose:args[3],outputPath:args[4],receiptId:args[5]??null});
        else if(command==='quarantine'&&args.length===4){
            await requestOfflineQuarantine({privatePath:args[0],operatorOrigin:args[1],installationId:args[2],receiptId:args[3]});
            process.stdout.write('Separate recovery data quarantined. No access restored; reapproval required.\n');
        }
        else if(['sign-reapproval','attest-reapproval'].includes(command)&&(args.length===8||args.length===10)){
            await signEmergencyReapprovalFile({privatePath:args[0],decisionPath:args[1],installationId:args[2],receiptId:args[3],accountId:args[4],
                kind:args[5],evidenceDigest:args[6],outputPath:args[7],companyId:args[8]??null,role:args[9]??null,attest:command==='attest-reapproval'});
        }
        else if((command==='sign-emergency-release'&&args.length===8)||(command==='attest-emergency-release'&&args.length===9)){
            await signEmergencyReleaseFile({privatePath:args[0],manifestPath:args[1],installationId:args[2],receiptId:args[3],approvalDigest:args[4],
                sourceResource:args[5],targetResource:args[6],outputPath:args[7],providerFenceKind:args[8]??null});
        }
        else if(command==='request-plan'&&args.length===7)await requestOfflineRecoveryPlan({privatePath:args[0],archivePath:args[1],operatorOrigin:args[2],installationId:args[3],planPath:args[4],operatorPublicPath:args[5],archivePublicPath:args[6]});
        else throw new Error('Invalid command');
        if(command!=='prepare-folder'&&command!=='quarantine')process.stdout.write('Offline owner file saved. Keep the private key offline.\n');
    }catch{process.stderr.write('Offline owner command failed; check exact arguments and file permissions. No private key was sent.\n');process.exitCode=1;}
}
