// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {createBackupProofClient,createBackupProofHandler} from './backup-proof-transport';
import type {BackupBindingChallenge,BackupBindingProof} from './backup-binding-proof';
import {randomUUID} from 'node:crypto';

const origin='https://operator.fixture.invalid',token='fixture-only-caller-token-0123456789abcdef';
const challenge:BackupBindingChallenge={installationId:randomUUID(),catalogRevision:1,entryId:'source',entryRevision:1,nonce:'a'.repeat(64)};
const proof:BackupBindingProof={challenge,observed:{binding:'exclusive-direct',providerResource:'dpg-example',destination:{host:'fake.invalid',port:5432,database:'fake'}},expiresAt:Date.now()+1000,signature:'A'.repeat(86)+'=='};
const signal=new AbortController().signal;

it('connects exact private HTTPS authority with bounded authenticated request and no credentials in response',async()=>{
 const issue=vi.fn(async()=>proof);
 const handle=createBackupProofHandler({callerToken:token,issue});
 const fetchImpl=vi.fn((url:RequestInfo|URL,init?:RequestInit)=>handle(new Request(url,init)));
 const client=createBackupProofClient({operatorOrigin:origin,callerToken:token,fetchImpl});
 expect(await client(challenge,signal)).toEqual(proof);
 expect(issue).toHaveBeenCalledOnce();
 expect(fetchImpl.mock.calls[0][0]).toBe(origin+'/internal/mrnode/backup-proof');
 expect(fetchImpl.mock.calls[0][1]?.redirect).toBe('error');
});
it('rejects missing auth, wrong endpoint, oversized request and invalid origin without touching issuer',async()=>{
 const issue=vi.fn(async()=>proof),handle=createBackupProofHandler({callerToken:token,issue});
 const path=origin+'/internal/mrnode/backup-proof';
 const request=(url:string,auth:string,body:string)=>new Request(url,{method:'POST',headers:{Authorization:auth,'Content-Type':'application/json'},body});
 expect((await handle(request(path,'Bearer wrong',JSON.stringify(challenge)))).status).toBe(403);
 expect((await handle(request(origin+'/wrong','Bearer '+token,JSON.stringify(challenge)))).status).toBe(404);
 expect((await handle(request(path,'Bearer '+token,'x'.repeat(4097)))).status).toBe(400);
 expect(issue).not.toHaveBeenCalled();
 expect(()=>createBackupProofClient({operatorOrigin:'http://operator.fixture.invalid',callerToken:token})).toThrow();
});
it('fails closed on unavailable authority, oversized response and canceled request',async()=>{
 const unavailable=vi.fn(async()=>new Response(null,{status:503}));
 const client=createBackupProofClient({operatorOrigin:origin,callerToken:token,fetchImpl:unavailable});
 expect(await client(challenge,signal)).toBeNull();
 expect(await client(challenge,AbortSignal.abort())).toBeNull();
 expect(unavailable).toHaveBeenCalledOnce();
 const oversized=createBackupProofClient({operatorOrigin:origin,callerToken:token,fetchImpl:async()=>new Response('x'.repeat(4097))});
 expect(await oversized(challenge,signal)).toBeNull();
});
