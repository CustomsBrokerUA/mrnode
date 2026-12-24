// Shared offline helper contract. No network, application import, or database
// credential in the returned error. Only an independent operator signs plans.
import {createHash,createPublicKey,sign,verify} from 'node:crypto';
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const hash=/^[a-f0-9]{64}$/;
import {distinctRecoveryProviderResources,recoveryResourceMatchesHost} from './provider-resource-id.mjs';
const dbName=/^mrnode_restore_[a-f0-9]{16}$/;
const roleName=/^mrnode_restore_role_[a-f0-9]{16}$/;
const maxLifetime=15*60*1000;
const fields=['installationId','receiptId','catalogRevision','restoreId','ciphertextSha256','archiveSignerSha256',
    'sourceResource','sourceHost','targetResource','targetUrl','caSha256','issuedAt','expiresAt'];
const fail=()=>new Error('Restore plan unavailable');

/** @param {import('node:crypto').KeyObject} key */
export const publicKeyFingerprint=key=>createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex');

/** @typedef {{installationId:string,receiptId:string,catalogRevision:number,restoreId:string,ciphertextSha256:string,
 * archiveSignerSha256:string,sourceResource:string,sourceHost:string,targetResource:string,targetUrl:string,caSha256:string,
 * issuedAt:number,expiresAt:number}} RestorePlan */
/** @typedef {RestorePlan & {signature:string}} SignedRestorePlan */
/** @param {RestorePlan} plan */
function canonical(plan){
    return Buffer.from(JSON.stringify(['MRNODE_OFFLINE_RESTORE_PLAN_V1',...fields.map(k=>plan[k])]),'utf8');
}
/** @param {RestorePlan} plan */
function validated(plan){
    if(!plan||!uuid.test(plan.installationId)||!uuid.test(plan.receiptId)||!uuid.test(plan.restoreId)||
        !Number.isSafeInteger(plan.catalogRevision)||plan.catalogRevision<0||plan.catalogRevision>2147483647||
        !hash.test(plan.ciphertextSha256)||!hash.test(plan.archiveSignerSha256)||!hash.test(plan.caSha256)||
        !distinctRecoveryProviderResources(plan.sourceResource,plan.targetResource)||
        typeof plan.sourceHost!=='string'||!plan.sourceHost||!Number.isSafeInteger(plan.issuedAt)||!Number.isSafeInteger(plan.expiresAt)||
        plan.expiresAt<=plan.issuedAt||plan.expiresAt-plan.issuedAt>maxLifetime)throw fail();
    const url=new URL(plan.targetUrl),database=decodeURIComponent(url.pathname.slice(1)),user=decodeURIComponent(url.username),password=decodeURIComponent(url.password);
    const port=Number(url.port||5432);
    if(!['postgresql:','postgres:'].includes(url.protocol)||!url.hostname||url.hostname.toLowerCase()===plan.sourceHost.toLowerCase()||
        !recoveryResourceMatchesHost(plan.sourceResource,plan.sourceHost)||!recoveryResourceMatchesHost(plan.targetResource,url.hostname)||
        !dbName.test(database)||!roleName.test(user)||database.slice(-16)!==user.slice(-16)||
        database.slice(-16)!==plan.restoreId.replace(/-/g,'').toLowerCase().slice(0,16)||!password||password.includes('\0')||
        !Number.isSafeInteger(port)||port<1||port>65535||url.hash||url.searchParams.get('sslmode')!=='verify-full'||
        [...url.searchParams.keys()].some(k=>k!=='sslmode'||url.searchParams.getAll(k).length!==1))throw fail();
    return {host:url.hostname,port,database,user,password};
}

/** Used only after the separate operator has reserved the verified stage and
 * provisioned a new isolated resource/role. A signature alone never proves
 * those actions: the issuer must obtain independent evidence first.
 * @param {RestorePlan} plan @param {import('node:crypto').KeyObject} operatorPrivate */
export function signOfflineRestorePlan(plan,operatorPrivate){
    validated(plan);
    if(Object.keys(plan).length!==fields.length||operatorPrivate.type!=='private'||operatorPrivate.asymmetricKeyType!=='ed25519')throw fail();
    return {...plan,signature:sign(null,canonical(plan),operatorPrivate).toString('base64')};
}

/** Verify pinned operator signature and strict dedicated destination before
 * any filesystem decryption or network access. The owner must not accept a
 * new verification key from an untrusted plan itself.
 * @param {unknown} value
 * @param {import('node:crypto').KeyObject} operatorKey
 * @param {import('node:crypto').KeyObject} archiveKey */
export function verifyOfflineRestorePlan(value,operatorKey,archiveKey,now=Date.now()){
    try{
        if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==fields.length+1||
            !fields.every(k=>Object.hasOwn(value,k))||!Object.hasOwn(value,'signature'))throw fail();
        const plan=/** @type {SignedRestorePlan} */(value);
        const target=validated(plan);
        if(operatorKey.type!=='public'||archiveKey.type!=='public'||operatorKey.asymmetricKeyType!=='ed25519'||archiveKey.asymmetricKeyType!=='ed25519'||
            operatorKey.equals(archiveKey)||publicKeyFingerprint(archiveKey)!==plan.archiveSignerSha256||
            plan.issuedAt>now+30000||plan.expiresAt<=now||typeof plan.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(plan.signature))throw fail();
        const sig=Buffer.from(plan.signature,'base64');
        if(sig.toString('base64')!==plan.signature||!verify(null,canonical(plan),operatorKey,sig))throw fail();
        return {installationId:plan.installationId,catalogRevision:plan.catalogRevision,restoreId:plan.restoreId,receiptId:plan.receiptId,ciphertextSha256:plan.ciphertextSha256,caSha256:plan.caSha256,
            expiresAt:plan.expiresAt,target};
    }catch{throw fail();}
}
