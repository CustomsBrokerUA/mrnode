import {generateKeyPairSync} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {issueTicket,verifyTicket} from './tickets.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const input={intent:{kind:'switch',activeDatabaseId:'current',activeRevision:3,catalogRevision:4,targetId:'copy',targetRevision:2,confirmation:'copy'},owner:{id:'owner',sessionVersion:4},source:{name:'source',oid:'123',role:'runtime'},key:privateKey,now:10000};
describe('owner local operation ticket',()=>{
 it('validates exact intent and physical source',()=>expect(verifyTicket(issueTicket(input),publicKey,10001).source.oid).toBe('123'));
 it('rejects changed source, target, expiry or signing key',()=>{
  const a=issueTicket(input);
  expect(()=>verifyTicket({...a,ticket:{...a.ticket,source:{...a.ticket.source,oid:'124'}}},publicKey,10001)).toThrow();
  expect(()=>verifyTicket({...a,ticket:{...a.ticket,intent:{...a.ticket.intent,targetId:'other',confirmation:'other'}}},publicKey,10001)).toThrow();
  expect(()=>verifyTicket(a,publicKey,130000)).toThrow();
  expect(()=>verifyTicket(a,generateKeyPairSync('ed25519').publicKey,10001)).toThrow();
 });
 it('rejects untrusted extra fields and same database switch',()=>{
  expect(()=>issueTicket({...input,intent:{...input.intent,databaseUrl:'other'}})).toThrow();
  expect(()=>issueTicket({...input,intent:{...input.intent,targetId:'current',confirmation:'current'}})).toThrow();
 });
});
