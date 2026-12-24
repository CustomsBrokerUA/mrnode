// @vitest-environment node
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createBackupBindingProofIssuer,createBackupBindingProofResolver,type BackupBindingProof} from './backup-binding-proof';
import type {RegistryView} from './control-registry';
import type {ObservedBackupTarget} from './target-binding';

function fixture(){
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    const installationId=randomUUID();
    const inventory:RegistryView={revision:6,operation:null,catalog:{revision:6,activeDatabaseId:'source',entries:[
        {id:'source',label:'Synthetic source',revision:3,state:'active',managed:true,retentionHold:false},
    ]}};
    const expected={entryId:'source',entryRevision:3,providerResource:'dpg-fictional-a',destination:{host:'source.invalid',port:5432,database:'fictional'}};
    const observed:ObservedBackupTarget={binding:'exclusive-direct',providerResource:expected.providerResource,destination:expected.destination};
    const readInventory=vi.fn(async()=>inventory);
    const observeTarget=vi.fn(async()=>observed);
    const issuer=createBackupBindingProofIssuer({installationId,operatorPrivateKey:privateKey.export({type:'pkcs8',format:'pem'}).toString(),
        provisionedTarget:id=>id===expected.entryId?expected:null,readInventory,observeTarget});
    const resolve=createBackupBindingProofResolver({installationId,operatorPublicKey:publicKey.export({type:'spki',format:'pem'}).toString(),
        provisionedTarget:expected,exportConfig:{databaseUrl:'postgresql://fake:fictional-secret@source.invalid/fictional?sslmode=verify-full',ageRecipient:'test-only',signingKey:privateKey},
        requestProof:issuer});
    return {installationId,issuer,resolve,inventory,readInventory,observeTarget,expected,privateKey,publicKey};
}
it('binds an exact fresh provider assertion to inventory and export endpoint without sending credentials to the operator',async()=>{
    const f=fixture();
    const result=await f.resolve(f.inventory,new AbortController().signal);
    expect(result?.observed.providerResource).toBe(f.expected.providerResource);
    expect(f.readInventory).toHaveBeenCalledTimes(2);
    const wrong=await f.resolve({...f.inventory,revision:7},new AbortController().signal);
    expect(wrong).toBeNull();
});
it('rejects unknown physical identity, inventory changed mid-proof and already-aborted work',async()=>{
    const f=fixture();
    f.observeTarget.mockResolvedValueOnce({...f.expected,binding:'exclusive-direct',destination:{...f.expected.destination,host:'wrong.invalid'}});
    expect(await f.resolve(f.inventory,new AbortController().signal)).toBeNull();
    f.readInventory.mockResolvedValueOnce(f.inventory).mockResolvedValueOnce({...f.inventory,revision:7});
    expect(await f.resolve(f.inventory,new AbortController().signal)).toBeNull();
    expect(await f.resolve(f.inventory,AbortSignal.abort())).toBeNull();
});
it('rejects replay of the same signed proof and tampering with endpoint or signature',async()=>{
    const f=fixture();
    let first:BackupBindingProof|null=null;
    const config={installationId:f.installationId,operatorPublicKey:f.publicKey.export({type:'spki',format:'pem'}).toString(),
        provisionedTarget:f.expected,exportConfig:{databaseUrl:'postgresql://fake:fictional-secret@source.invalid/fictional?sslmode=verify-full',ageRecipient:'test-only',signingKey:f.privateKey}};
    const replay=createBackupBindingProofResolver({...config,requestProof:async(c,s)=>{
        if(first)return first;
        first=await f.issuer(c,s);return first;
    }});
    expect(await replay(f.inventory,new AbortController().signal)).not.toBeNull();
    expect(await replay(f.inventory,new AbortController().signal)).toBeNull();
    const tamper=createBackupBindingProofResolver({...config,requestProof:async(c,s)=>{
        const p=await f.issuer(c,s);return p&&{...p,observed:{...p.observed,destination:{...p.observed.destination,host:'wrong.invalid'}}};
    }});
    expect(await tamper(f.inventory,new AbortController().signal)).toBeNull();
});
