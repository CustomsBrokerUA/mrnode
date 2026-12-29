import {sign,verify,createPublicKey,timingSafeEqual} from 'node:crypto';
const bytes=p=>Buffer.from(JSON.stringify(['MRNODE-RUNTIME-CONNECTION/v1',p.challenge,p.name,p.oid,p.role,p.commit,p.at]));
const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function tokenMatches(expected,actual){
    if(!hash(expected)||!hash(actual))return false;
    return timingSafeEqual(Buffer.from(expected),Buffer.from(actual));
}
export function signConnectionProof(source,challenge,key,now=Date.now()){
    if(!hash(challenge)||typeof source.name!=='string'||!/^\d+$/.test(source.oid)||typeof source.role!=='string'||!/^([a-f0-9]{40})$/.test(source.commit??''))throw Error('proof_invalid');
    const proof={challenge,name:source.name,oid:source.oid,role:source.role,commit:source.commit,at:now};
    return {proof,signature:sign(null,bytes(proof),key).toString('base64')};
}
export function verifyConnectionProof(result,expected,challenge,key,now=Date.now()){
    try{const p=result.proof;const publicKey=key.type==='public'?key:createPublicKey(key);return p.challenge===challenge&&p.name===expected.name&&p.oid===expected.oid&&p.role===expected.role&&p.commit===expected.commit&&Number.isSafeInteger(p.at)&&Math.abs(now-p.at)<60000&&verify(null,bytes(p),publicKey,Buffer.from(result.signature,'base64'));}catch{return false;}
}
