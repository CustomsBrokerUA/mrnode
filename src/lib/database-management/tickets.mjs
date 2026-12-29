// Shared by authenticated MRNode API and owner-local operator. No private keys over HTTP.
import { createPublicKey,randomBytes,sign,verify } from 'node:crypto';
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(v);
const rev=v=>Number.isSafeInteger(v)&&v>=0&&v<2147483647;
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(value,fields)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===fields.slice().sort().join(',');
export function validIntent(v) {
    if(!v||!['restore','verify','switch','promote','delete'].includes(v.kind)||!id(v.activeDatabaseId)||!rev(v.activeRevision)||!rev(v.catalogRevision))return false;
    if(v.kind==='restore'||v.kind==='verify')return exact(v,['kind','activeDatabaseId','activeRevision','catalogRevision','fileHash','fileBytes'])&&hex(v.fileHash)&&Number.isSafeInteger(v.fileBytes)&&v.fileBytes>72&&v.fileBytes<=256*1024*1024;
    return exact(v,['kind','activeDatabaseId','activeRevision','catalogRevision','targetId','targetRevision','confirmation'])&&id(v.targetId)&&rev(v.targetRevision)&&v.targetId!==v.activeDatabaseId&&v.confirmation===v.targetId;
}
function validSource(v){return exact(v,['name','oid','role'])&&id(v.name)&&typeof v.oid==='string'&&/^\d{1,10}$/.test(v.oid)&&id(v.role);}
const payload=t=>Buffer.from(JSON.stringify(['MRNODE-LOCAL-OPERATOR-TICKET/v1',t.nonce,t.issuedAt,t.expiresAt,t.ownerId,t.sessionVersion,t.source.name,t.source.oid,t.source.role,t.intent.kind,t.intent.activeDatabaseId,t.intent.activeRevision,t.intent.catalogRevision,t.intent.targetId??null,t.intent.targetRevision??null,t.intent.confirmation??null,t.intent.fileHash??null,t.intent.fileBytes??null]));
export function issueTicket({intent,owner,source,key,now=Date.now()}){
    if(!validIntent(intent)||!validSource(source)||!id(owner?.id)||!rev(owner?.sessionVersion)||!Number.isSafeInteger(now)||key?.asymmetricKeyType!=='ed25519'||key.type!=='private')throw Error('invalid_ticket');
    const ticket={nonce:randomBytes(32).toString('hex'),issuedAt:now,expiresAt:now+120000,ownerId:owner.id,sessionVersion:owner.sessionVersion,source,intent};
    return {ticket,signature:sign(null,payload(ticket),key).toString('base64')};
}
export function verifyTicket(envelope,key,now=Date.now()){
    if(!exact(envelope,['ticket','signature']))throw Error('invalid_ticket');
    const t=envelope.ticket;
    if(!exact(t,['nonce','issuedAt','expiresAt','ownerId','sessionVersion','source','intent'])||!hex(t.nonce)||!id(t.ownerId)||!rev(t.sessionVersion)||!validIntent(t.intent)||!validSource(t.source)||!Number.isSafeInteger(t.issuedAt)||t.expiresAt!==t.issuedAt+120000||now<t.issuedAt-5000||now>=t.expiresAt||typeof envelope.signature!=='string'||!/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature))throw Error('invalid_ticket');
    const publicKey=key?.type==='public'?key:createPublicKey(key);
    if(publicKey.asymmetricKeyType!=='ed25519'||!verify(null,payload(t),publicKey,Buffer.from(envelope.signature,'base64')))throw Error('invalid_ticket');
    return t;
}
