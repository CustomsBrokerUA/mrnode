// @vitest-environment node
import {generateKeyPairSync} from 'node:crypto';
import {execFile as execFileCb,spawnSync} from 'node:child_process';
import {createServer} from 'node:https';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {once} from 'node:events';
import {Readable} from 'node:stream';
import {promisify} from 'node:util';
import {PrismaClient} from '@prisma/client';
import bcrypt from 'bcryptjs';
import {expect,it,vi} from 'vitest';
import {PostgresControlRegistry} from './control-registry';
import {createBackupBindingProofIssuer} from './backup-binding-proof';
import {createBackupProofHandler} from './backup-proof-transport';
import {stageVerifiedDatabaseBackup} from './import';

const enabled=process.env.MRNODE_RUNTIME_DOWNLOAD_ROUTE_FIXTURE==='1';
const auth=vi.hoisted(()=>vi.fn());
vi.mock('@/auth',()=>({auth}));
vi.mock('@/lib/admin-company-access',()=>({ADMIN_EMAIL:'owner@example.invalid'})); // synthetic exact owner only
const execFile=promisify(execFileCb);
const installation='1ff4eff6-e926-46c8-a967-5f6901de50b9';

it.runIf(enabled)('real owner route, HTTPS independent proof, PostgreSQL lease, password and encrypted pg_dump',async()=>{
    const root=process.env.MRNODE_ROUTE_FIXTURE_ROOT!;
    const ca=join(root,'fixture.crt');
    const make=(role:string,which:'source'|'control')=>`postgresql://${role}:fixture-local-only@${which==='source'?'localhost:38543/qa_application':'127.0.0.1:38544/qa_control'}?sslmode=require&sslaccept=strict&sslcert=${ca}`;
    expect(process.env.DATABASE_URL).toBe(make('qa_download_app','source'));
    const source=new PrismaClient({datasources:{db:{url:make('qaprovision','source')}}});
    const control=new PrismaClient({datasources:{db:{url:make('qaprovision','control')}}});
    const proofRead=new PrismaClient({datasources:{db:{url:make('qa_download_control_read','control')}}});
    const owner={id:'fixture-owner',email:'owner@example.invalid'};
    const password='synthetic-test-password';
    const signer=generateKeyPairSync('ed25519'),operator=generateKeyPairSync('ed25519');
    const ageIdentity=join(root,'offline-fixture.agekey');
    let server:ReturnType<typeof createServer>|null=null;
    try{
        const hash=await bcrypt.hash(password,4);
        await source.$executeRaw`INSERT INTO "User"(id,email,"sessionVersion","passwordHash") VALUES(${owner.id},${owner.email},1,${hash})`;
        const getIdentity=async(db:PrismaClient)=>(await db.$queryRaw<Array<{id:string}>>`SELECT system_identifier::text id FROM pg_control_system()`)[0]?.id;
        const sourceIdentity=await getIdentity(source);
        expect(sourceIdentity).not.toBe(await getIdentity(control));
        const expected={entryId:'source',entryRevision:2,providerResource:'local-physical-source',destination:{host:'localhost',port:38543,database:'qa_application'}};
        const registry=new PostgresControlRegistry(proofRead,installation);
        const issuer=createBackupBindingProofIssuer({installationId:installation,
            operatorPrivateKey:operator.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            provisionedTarget:id=>id===expected.entryId?expected:null,
            readInventory:()=>registry.read(),
            observeTarget:async()=>await getIdentity(source)===sourceIdentity?
                {binding:'exclusive-direct',providerResource:expected.providerResource,destination:expected.destination}:null});
        const token='synthetic-only-proof-caller-token-0123456789';
        const proofHandler=createBackupProofHandler({callerToken:token,issue:issuer});
        server=createServer({key:await readFile(join(root,'fixture.key')),cert:await readFile(ca)},async(req,res)=>{
            try{
                const chunks:Buffer[]=[];let size=0;
                for await(const chunk of req){size+=chunk.length;if(size>4096){res.writeHead(413);res.end();return;}chunks.push(Buffer.from(chunk));}
                const headers=new Headers();
                for(const [key,value] of Object.entries(req.headers))if(typeof value==='string')headers.set(key,value);
                const response=await proofHandler(new Request('https://127.0.0.1:38545'+req.url,{method:req.method,headers,body:new Uint8Array(Buffer.concat(chunks))}));
                res.writeHead(response.status,Object.fromEntries(response.headers));
                res.end(Buffer.from(await response.arrayBuffer()));
            }catch{res.writeHead(503);res.end();}
        });
        server.listen(38545,'127.0.0.1');await once(server,'listening');
        await execFile('/usr/bin/age-keygen',['-o',ageIdentity]);
        const recipient=(await execFile('/usr/bin/age-keygen',['-y',ageIdentity])).stdout.trim();
        const settings={
            MRNODE_DATABASE_BACKUP_UI_ENABLED:'1',MRNODE_DATABASE_BACKUP_DOWNLOAD_ENABLED:'1',MRNODE_DATABASE_BACKUP_OWNER_ID:owner.id,
            MRNODE_DATABASE_CONTROL_INSTALLATION_ID:installation,MRNODE_DATABASE_CONTROL_READ_URL:make('qa_download_control_read','control'),
            MRNODE_DATABASE_CONTROL_DOWNLOAD_URL:make('qa_download_control_lease','control'),MRNODE_DATABASE_CONTROL_REAUTH_URL:make('qa_download_control_reauth','control'),
            MRNODE_DATABASE_BACKUP_EXPORT_URL:'postgresql://qa_download_reader:fixture-local-only@localhost:38543/qa_application?sslmode=verify-full',
            MRNODE_DATABASE_BACKUP_CA_FILE:ca,MRNODE_DATABASE_BACKUP_ENTRY_ID:'source',MRNODE_DATABASE_BACKUP_ENTRY_REVISION:'2',
            MRNODE_DATABASE_BACKUP_PROVIDER_RESOURCE:expected.providerResource,MRNODE_DATABASE_BACKUP_AGE_RECIPIENT:recipient,
            MRNODE_DATABASE_BACKUP_SIGNER_PRIVATE_KEY:signer.privateKey.export({type:'pkcs8',format:'pem'}).toString(),
            MRNODE_DATABASE_BACKUP_PROOF_PUBLIC_KEY:operator.publicKey.export({type:'spki',format:'pem'}).toString(),
            MRNODE_DATABASE_BACKUP_ORIGIN:'https://app.fixture.invalid',MRNODE_DATABASE_BACKUP_PROOF_ORIGIN:'https://127.0.0.1:38545',
            MRNODE_DATABASE_BACKUP_PROOF_CALLER_TOKEN:token,
        };
        for(const [k,v] of Object.entries(settings))vi.stubEnv(k,v);
        const {POST}=await import('@/app/api/admin/backups/download/route');
        const request=(pw:string,revision=2)=>new Request('https://app.fixture.invalid/api/admin/backups/download',{
            method:'POST',headers:{Origin:'https://app.fixture.invalid','Content-Type':'application/json','Sec-Fetch-Site':'same-origin'},
            body:JSON.stringify({command:{kind:'download',activeDatabaseId:'source',catalogRevision:revision},password:pw}),
        });
        auth.mockResolvedValue({user:{...owner,id:'wrong-fixture'}});
        expect((await POST(request(password))).status).toBe(403);
        auth.mockResolvedValue({user:owner});
        expect((await POST(request('wrong-password'))).status).toBe(403);
        const unavailable=await POST(request(password,1));expect(unavailable.status).toBe(503);
        expect(unavailable.headers.has('Content-Disposition')).toBe(false);
        const result=await POST(request(password));
        expect(result.status).toBe(200);
        expect(result.headers.get('content-disposition')).toBe('attachment; filename="mrnode-backup.mrnode"');
        const envelope=Buffer.from(await result.arrayBuffer());
        expect(envelope.subarray(0,8).toString()).toBe('MRNODE01');
        expect(envelope.includes('fictional-secret-marker')).toBe(false);
        const staged=await stageVerifiedDatabaseBackup(Readable.from([envelope]),{trustedSigner:signer.publicKey,stagingRoot:root});
        await staged.release();
        const ciphertext=join(root,'ciphertext.age');await writeFile(ciphertext,envelope.subarray(72),{mode:0o600,flag:'wx'});
        const plaintext=spawnSync('/usr/bin/age',['--decrypt','-i',ageIdentity,ciphertext],{maxBuffer:1024*1024,timeout:10000});
        expect(plaintext.status).toBe(0);
        const listing=spawnSync('/usr/bin/pg_restore',['--list'],{input:plaintext.stdout,encoding:'utf8',timeout:10000});
        expect(listing.status).toBe(0);expect(listing.stdout).toContain('fictional_records');
        expect(listing.stdout).toContain('TABLE DATA');
        const attempts=await control.$queryRaw<Array<{attempts:number}>>`SELECT attempts FROM mrnode_control.reauth_window WHERE installation_id=${installation}::uuid`;
        expect(attempts[0]?.attempts).toBe(3);
    }finally{
        vi.unstubAllEnvs();
        if(server){server.closeAllConnections();await new Promise<void>(resolve=>server!.close(()=>resolve()));}
        await Promise.allSettled([source,control,proofRead].map(db=>db.$disconnect()));
    }
},60000);
