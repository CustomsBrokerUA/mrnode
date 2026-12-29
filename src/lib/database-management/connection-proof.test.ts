import {describe,it,expect} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {signConnectionProof,verifyConnectionProof,tokenMatches} from './connection-proof.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const source={name:'source',oid:'123',role:'runtime',commit:'a'.repeat(40)},challenge='b'.repeat(64);
describe('signed runtime database proof',()=>{
 it('binds exact physical identity, runtime role, release and challenge',()=>{
  const p=signConnectionProof(source,challenge,privateKey,10000);
  expect(verifyConnectionProof(p,source,challenge,publicKey,10001)).toBe(true);
  for(const changed of [{oid:'124'},{role:'other'},{commit:'c'.repeat(40)}])expect(verifyConnectionProof(p,{...source,...changed},challenge,publicKey,10001)).toBe(false);
  expect(verifyConnectionProof(p,source,'d'.repeat(64),publicKey,10001)).toBe(false);
  expect(verifyConnectionProof(p,source,challenge,publicKey,71000)).toBe(false);
 });
 it('requires a matching bounded secret',()=>{expect(tokenMatches(challenge,challenge)).toBe(true);expect(tokenMatches(challenge,'a'.repeat(64))).toBe(false);expect(tokenMatches(challenge,'wrong')).toBe(false);});
});
