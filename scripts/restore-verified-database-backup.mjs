// Owner-local helper, Node 20+. The AGE identity is only read by the local
// age subprocess; it is never uploaded. Plain dump passes only through pipes
// directly to a separately provisioned PostgreSQL restore role. No --clean,
// no owner/ACL restore, no shell, no arbitrary or unsigned database URL.
import {createHash,createPublicKey,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {constants,createReadStream} from 'node:fs';
import {open,mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,isAbsolute} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {pathToFileURL} from 'node:url';
import {DATABASE_BACKUP_ENVELOPE_HEADER_BYTES,stageVerifiedDatabaseBackup} from '../src/lib/admin-database-backup/envelope-validator.mjs';
import {verifyOfflineRestorePlan} from '../src/lib/admin-database-backup/offline-restore-plan.mjs';
import {createOwnerPrivateFolder,readOwnerPrivateFile,assertOwnerPrivateFile} from './owner-private-storage.mjs';
const fail=()=>new Error('Restore not confirmed. Isolate destination and reconcile with operator before retrying.');
async function regularFile(path,max){
    const f=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
    try{const stats=await f.stat();if(!stats.isFile()||stats.size>max)throw fail();return await f.readFile();}
    finally{await f.close();}
}
// Linux/Windows trusted CA bundles often exceed 64 KiB. Keep a bounded
// exact-hash check before starting any database or decryption process.
/** @param {string} path @param {string} expectedSha256 */
export async function readPinnedRestoreCa(path,expectedSha256){
    if(!/^[a-f0-9]{64}$/.test(expectedSha256))throw fail();
    const ca=await regularFile(path,1024*1024);
    if(!ca.length||createHash('sha256').update(ca).digest('hex')!==expectedSha256)throw fail();
    return ca;
}
async function pinnedKey(path){
    const pem=(await regularFile(path,4096)).toString('ascii').trim();
    if(!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----$/.test(pem))throw fail();
    return createPublicKey(pem);
}
const completed=child=>new Promise((resolve,reject)=>{
    child.once('error',()=>reject(fail()));
    child.once('close',(code,signal)=>code===0&&!signal?resolve():reject(fail()));
});
function stop(child){if(child?.pid&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}

/** @param {{planPath:string,operatorPem:string,archivePem:string,backupPath:string,identityPath:string,caPath:string,
 * ageExecutable:string,pgRestoreExecutable:string}} input */
export async function restoreVerifiedDatabaseBackup(input){
    let root,staged,age,restore;
    try{
        if(!isAbsolute(input.ageExecutable)||!isAbsolute(input.pgRestoreExecutable)||!isAbsolute(input.identityPath))throw fail();
        const operator=await pinnedKey(input.operatorPem),archive=await pinnedKey(input.archivePem);
        const planBytes=await readOwnerPrivateFile(input.planPath,8192);
        let verified;
        try{verified=verifyOfflineRestorePlan(JSON.parse(planBytes.toString('utf8')),operator,archive);}finally{planBytes.fill(0);}
        const ca=await readPinnedRestoreCa(input.caPath,verified.caSha256);
        // The supplied AGE identity path must be a regular local file.
        const identityBytes=await readOwnerPrivateFile(input.identityPath,65536);
        try{
            // Only a native age X25519 identity; never invoke age plugins
            // or accept extra executable/plugin identities.
            const lines=identityBytes.toString('ascii').split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#'));
            if(lines.length!==1||!/^AGE-SECRET-KEY-1[023456789ACDEFGHJKLMNPQRSTUVWXYZ]{58}$/.test(lines[0]))throw fail();
        }finally{identityBytes.fill(0);}
        root=process.platform==='win32'?await createOwnerPrivateFolder(join(tmpdir(),'mrnode-offline-restore-'+randomBytes(16).toString('hex'))):await mkdtemp(join(tmpdir(),'mrnode-offline-restore-'));
        const trustedCa=join(root,'verified-ca.pem');await writeFile(trustedCa,ca,{flag:'wx',mode:0o600});
        const source=await open(input.backupPath,constants.O_RDONLY|constants.O_NONBLOCK);
        try{if(!(await source.stat()).isFile())throw fail();
            staged=await stageVerifiedDatabaseBackup(source.createReadStream({autoClose:false}),{trustedSigner:archive,stagingRoot:root});
        }finally{await source.close();}
        if(staged.ciphertextSha256!==verified.ciphertextSha256||verified.expiresAt<=Date.now())throw fail();
        const signal=AbortSignal.timeout(Math.min(10*60*1000,verified.expiresAt-Date.now()));
        const v=verified.target;
        // Only temporary restricted target credentials in the PG child env.
        // Never copy the ambient database environment or print credentials.
        const clean={PATH:process.env.PATH,HOME:root,LANG:'C',SystemRoot:process.env.SystemRoot};
        const identityPath=await assertOwnerPrivateFile(input.identityPath);
        age=spawn(input.ageExecutable,['--decrypt','-i',identityPath],{env:clean,cwd:root,stdio:['pipe','pipe','ignore'],shell:false,signal});
        restore=spawn(input.pgRestoreExecutable,['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--no-password','--dbname',v.database],{
            env:{...clean,PGHOST:v.host,PGPORT:String(v.port),PGDATABASE:v.database,PGUSER:v.user,PGPASSWORD:v.password,
                PGSSLMODE:'verify-full',PGSSLROOTCERT:trustedCa,PGCONNECT_TIMEOUT:'5',PGOPTIONS:'-c lock_timeout=5000 -c statement_timeout=60000'},
            cwd:root,stdio:['pipe','ignore','ignore'],shell:false,signal});
        try{
            await Promise.all([completed(age),completed(restore),
                pipeline(createReadStream(staged.path,{start:DATABASE_BACKUP_ENVELOPE_HEADER_BYTES}),age.stdin,{signal}),
                pipeline(age.stdout,restore.stdin,{signal})]);
        }catch{stop(age);stop(restore);throw fail();}
        if(signal.aborted)throw fail();
        return {status:'restore_stream_completed',restoreId:verified.restoreId};
    }catch{stop(age);stop(restore);throw fail();}
    finally{if(staged)await staged.release().catch(()=>{});if(root)await rm(root,{recursive:true,force:true}).catch(()=>{});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
    const args=process.argv.slice(2);
    if(args.length!==8){
        console.error('Usage: node restore-verified-database-backup.mjs <signed-plan.json> <pinned-operator.pem> <pinned-archive.pem> <backup.mrnode> <local-age-identity> <trusted-ca.pem> <absolute-age-executable> <absolute-pg_restore-executable>');
        process.exitCode=2;
    }else{
        try{
            const [planPath,operatorPem,archivePem,backupPath,identityPath,caPath,ageExecutable,pgRestoreExecutable]=args;
            await restoreVerifiedDatabaseBackup({planPath,operatorPem,archivePem,backupPath,identityPath,caPath,ageExecutable,pgRestoreExecutable});
            console.log('Restore stream completed in the separate destination. The operator must independently verify it before activation.');
        }catch{console.error('Restore not confirmed. Do not retry until the separate database is checked by the operator.');process.exitCode=1;}
    }
}
