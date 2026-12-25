/** Opt-in, exclusively fresh local PostgreSQL clusters with invented data.
 * Never set these variables on a deployed app. */
import { describe,it,expect,vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import bcrypt from 'bcryptjs';
import { BACKUP_IDENTITY_SQL, readBackupDatabaseIdentity, sameBackupDatabaseIdentity } from './export';
import { stageVerifiedDatabaseBackup } from './envelope-validator.mjs';
const mock=vi.hoisted(()=>({ user:null as null|{id:string;email:string} }));
vi.mock('server-only',()=>({}));
vi.mock('@/auth',()=>({auth:async()=>mock.user?{user:mock.user}:null}));
vi.mock('@/lib/admin-company-access',()=>({ADMIN_EMAIL:'owner@mrnode-qa.invalid'}));
const enabled=process.env.MRNODE_SIMPLE_BACKUP_LOCAL_TEST==='1';
function exactUrl(value: string|undefined, name: string){
    const u = new URL(value??'');
    if(u.hostname!=='localhost'||u.username!=='qa_restore_login'||u.pathname!=='/'+name||!u.password||
        u.searchParams.get('sslaccept')!=='strict'||u.searchParams.get('sslmode')!=='require') throw new Error('Disposable loopback database required');
    return u;
}
const owner={id:'qa-local-owner',email:'owner@mrnode-qa.invalid'};
const member={id:'qa-local-member',email:'member@mrnode-qa.invalid'};
const origin='https://mrnode-qa.invalid';
const req=(password:string)=>new Request(origin+'/api/admin/backups/download',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/json'},body:JSON.stringify({password})});
function completed(child:ReturnType<typeof spawn>,label='local tool'){return new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>code===0&&!signal?resolve():reject(new Error(label+' failed (exit '+code+')')));});}
describe.skipIf(!enabled)('actual isolated PostgreSQL backup and restore',()=>{
    it('serves the exact signed encrypted archive to owner, restores to independent target and verifies full table contents',async()=>{
        const source=exactUrl(process.env.DATABASE_URL,'mrnode_simple_backup_source');
        const target=exactUrl(process.env.MRNODE_SIMPLE_BACKUP_LOCAL_TARGET_URL,'mrnode_simple_backup_target');
        expect(source.port).not.toBe(target.port);
        const sourceDb=new PrismaClient({datasources:{db:{url:source.toString()}}});
        const targetDb=new PrismaClient({datasources:{db:{url:target.toString()}}});
        const root=await mkdtemp(join(tmpdir(),'simple-backup-test-'));
        const age=process.env.MRNODE_SIMPLE_BACKUP_AGE!;
        const keygen=process.env.MRNODE_SIMPLE_BACKUP_LOCAL_AGE_KEYGEN!;
        const restore=process.env.MRNODE_SIMPLE_BACKUP_LOCAL_PG_RESTORE!;
        const caFile=process.env.MRNODE_SIMPLE_BACKUP_CA_FILE!;
        const key=join(root,'native-age-key.txt');
        const wrongKey=join(root,'wrong-age-key.txt');
        const signer=generateKeyPairSync('ed25519');
        const secret=randomBytes(24).toString('hex');
        const tables=(db:PrismaClient)=>db.$queryRaw<Array<{tablename:string}>>`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`;
        const snapshot=async(db:PrismaClient)=>{
            const result:Record<string,string>={};
            for(const {tablename} of await tables(db)){
                if(tablename==='OperationLock')continue; // live preparation lock removed after serving; it is in the backup snapshot
                if(!/^[A-Za-z0-9_]+$/.test(tablename))throw new Error('Unexpected synthetic table');
                const [row]=await db.$queryRawUnsafe<Array<{data:string}>>(`SELECT COALESCE(jsonb_agg(t ORDER BY t::text)::text,'[]') AS data FROM (SELECT to_jsonb(x) AS t FROM public."${tablename}" x) q`);
                result[tablename]=createHash('sha256').update(row.data).digest('hex');
            }
            return result;
        };
        let verified:Awaited<ReturnType<typeof stageVerifiedDatabaseBackup>>|undefined;
        try{
            expect(await sourceDb.user.count()).toBe(0);expect(await tables(targetDb)).toEqual([]);
            // Exact same-source metadata via the actual strict-TLS libpq client,
            // and refusal of a separate physical database, without hosted credentials.
            const libpq=(url:URL)=>{const u=new URL(url);u.search='?sslmode=verify-full';return {databaseUrl:u.toString(),databaseCaFile:caFile,ageRecipient:'age1'+'q'.repeat(58),signingKey:signer.privateKey,psqlExecutable:process.env.MRNODE_SIMPLE_BACKUP_LOCAL_PSQL};};
            const internal=(await sourceDb.$queryRawUnsafe<Array<{identity:string}>>(BACKUP_IDENTITY_SQL))[0].identity;
            const same=await readBackupDatabaseIdentity(libpq(source),new AbortController().signal);
            const different=await readBackupDatabaseIdentity(libpq(target),new AbortController().signal);
            expect(sameBackupDatabaseIdentity(internal,same)).toBe(true);
            expect(sameBackupDatabaseIdentity(internal,different)).toBe(false);
            await sourceDb.user.createMany({data:[{...owner,passwordHash:await bcrypt.hash(secret,12)},{...member,passwordHash:null}]});
            await sourceDb.company.create({data:{id:'qa-company',name:'Synthetic test company',edrpou:'00000001'}});
            await sourceDb.userCompany.createMany({data:[{userId:owner.id,companyId:'qa-company',role:'OWNER'},{userId:member.id,companyId:'qa-company',role:'VIEWER',isActive:false}]});
            await sourceDb.declaration.create({data:{id:'qa-declaration',companyId:'qa-company',mrn:'QA-MRN',xmlData:'<synthetic>example</synthetic>',status:'CLEARED'}});
            await sourceDb.declarationComment.create({data:{id:'qa-comment',declarationId:'qa-declaration',text:'Synthetic comment'}});
            await completed(spawn(keygen,['-o',key],{stdio:'ignore'}));
            await completed(spawn(keygen,['-o',wrongKey],{stdio:'ignore'}));
            const recipient=(await readFile(key,'utf8')).match(/^# public key: (age1\S+)$/m)?.[1];expect(recipient).toBeTruthy();
            Object.assign(process.env,{MRNODE_SIMPLE_BACKUP_ENABLED:'1',MRNODE_SIMPLE_BACKUP_ORIGIN:origin,MRNODE_SIMPLE_BACKUP_OWNER_ID:owner.id,
                MRNODE_SIMPLE_BACKUP_AGE_RECIPIENT:recipient,MRNODE_SIMPLE_BACKUP_SIGNER_PRIVATE_KEY:signer.privateKey.export({type:'pkcs8',format:'pem'}).toString()});
            const {POST}=await import('@/app/api/admin/backups/download/route');
            mock.user=null;expect((await POST(req(secret))).status).toBe(403);
            mock.user=member;expect((await POST(req(secret))).status).toBe(403);
            mock.user=owner;expect((await POST(req('wrong-password'))).status).toBe(403);
            const response=await POST(req(secret));expect(response.status).toBe(200);
            const envelope=Buffer.from(await response.arrayBuffer());
            expect(envelope.length).toBe(Number(response.headers.get('content-length')));
            expect(envelope.subarray(0,8).toString()).toBe('MRNODE01');
            verified=await stageVerifiedDatabaseBackup(Readable.from([envelope]),{trustedSigner:signer.publicKey,stagingRoot:root});
            const ciphertextFile=join(root,'copy.age');await writeFile(ciphertextFile,envelope.subarray(72),{mode:0o600,flag:'wx'});
            const wrong=spawn(age,['--decrypt','--identity',wrongKey,ciphertextFile],{stdio:'ignore'});
            await expect(completed(wrong)).rejects.toThrow();
            const decrypt=spawn(age,['--decrypt','--identity',key],{stdio:['pipe','pipe','ignore']});
            const pg=spawn(restore,['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--no-password','--dbname','mrnode_simple_backup_target'],{
                env:{NODE_ENV:'test',PATH:'/usr/bin:/bin',PGHOST:'localhost',PGPORT:target.port,PGDATABASE:'mrnode_simple_backup_target',PGUSER:'qa_restore_login',
                    PGPASSWORD:decodeURIComponent(target.password),PGSSLMODE:'verify-full',PGSSLROOTCERT:caFile},stdio:['pipe','ignore','ignore']});
            await Promise.all([completed(decrypt,'age decrypt'),completed(pg,'pg_restore'),pipeline(createReadStream(verified.path,{start:72}),decrypt.stdin!),pipeline(decrypt.stdout!,pg.stdin!)]);
            const sourceSnapshot=await snapshot(sourceDb),targetSnapshot=await snapshot(targetDb);
            expect(targetSnapshot).toEqual(sourceSnapshot);
            expect(await targetDb.declaration.count()).toBe(1);expect(await targetDb.declarationComment.count()).toBe(1);
            expect(await targetDb.user.count()).toBe(2);expect(await targetDb.company.count()).toBe(1);
            expect(await targetDb.userCompany.count({where:{isActive:false}})).toBe(1);
            expect(await targetDb.operationLock.count()).toBe(1);
            expect(await sourceDb.operationLock.count()).toBe(0);
            // Cross-process preparation lock checked by the real database, not a mock.
            const locked=await sourceDb.operationLock.create({data:{scopeKey:'owner-database-backup-download',operation:'synthetic-test',userId:owner.id,expiresAt:new Date(Date.now()+60000)}});
            expect((await POST(req(secret))).status).toBe(409);await sourceDb.operationLock.delete({where:{id:locked.id}});
            for(let i=0;i<6;i++)expect((await POST(req('wrong-password'))).status).toBe(403);
            expect((await POST(req(secret))).status).toBe(429);
            console.log('LOCAL_BACKUP_RESTORE_PASS public_tables='+ (await tables(sourceDb)).length +' encrypted_bytes='+envelope.length+' exact_stable_table_hashes=true');
        }finally{
            if(verified)await verified.release();
            await Promise.all([sourceDb.$disconnect(),targetDb.$disconnect()]);
            // The runtime's db singleton may be distinct from the fixture clients.
            const {db}=await import('@/lib/db');await db.$disconnect();
            await rm(root,{recursive:true,force:true});
        }
    },60000);
});
