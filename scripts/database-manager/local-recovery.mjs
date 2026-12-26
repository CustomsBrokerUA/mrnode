// A separate owner-local PostgreSQL instance is provisioned only for backup verification.
import {spawnSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {writeFile,unlink,rm,realpath,lstat} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {createServer} from 'node:net';
import {createOwnerPrivateFolder} from './owner-private-storage.mjs';
import {createPostgresOperator} from './postgres-operator.mjs';
const fail=code=>Object.assign(Error(code),{code});
async function freePort(){
    const s=createServer();return await new Promise((resolve,reject)=>{s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(e=>e?reject(e):resolve(p));});});
}
export async function withLocalRecovery(c,fn){
    if(!['initdb','pgCtl','psql','pgRestore','age','workRoot'].every(k=>isAbsolute(c[k]??'')))throw fail('local_recovery_tools_missing');
    const root=await realpath(c.workRoot),st=await lstat(c.workRoot);
    if(!st.isDirectory()||st.isSymbolicLink()||(process.platform!=='win32'&&(st.mode&0o077)!==0))throw fail('private_recovery_folder_required');
    const work=await createOwnerPrivateFolder(join(root,'verify-'+randomBytes(12).toString('hex')));
    const data=join(work,'cluster'),pwfile=join(work,'password');
    const user='mrnode_local_verify',password=randomBytes(32).toString('base64url'),port=await freePort();
    let attempted=false,stopped=false;
    const env={PATH:process.env.PATH,HOME:process.env.HOME,SystemRoot:process.env.SystemRoot,LANG:'C',LD_LIBRARY_PATH:c.ldLibraryPath??process.env.LD_LIBRARY_PATH};
    const call=(exe,args,timeout=60000)=>spawnSync(exe,args,{env,timeout,windowsHide:true,stdio:['ignore','ignore','ignore']});
    try{
        await writeFile(pwfile,password+'\n',{flag:'wx',mode:0o600});
        const initialized=call(c.initdb,['-D',data,'-U',user,'--auth=scram-sha-256','--pwfile',pwfile,'--no-locale',...(c.shareDir&&isAbsolute(c.shareDir)?['-L',c.shareDir]:[])]);
        await unlink(pwfile);
        if(initialized.status!==0)throw fail('local_init_failed');
        attempted=true;
        const args=['-D',data,'-o',"-h 127.0.0.1 -p "+port+(process.platform==='win32'?'':" -c unix_socket_directories=''"),'-l',join(work,'postgres.log'),'-w','-t','20','start'];
        if(call(c.pgCtl,args).status!==0)throw fail('local_pg_start_failed');
        const op=createPostgresOperator({localOnly:true,host:'127.0.0.1',port,controlDatabase:'postgres',adminUser:user,adminPassword:password,psql:c.psql,pgRestore:c.pgRestore,age:c.age});
        return await fn(op);
    }finally{
        if(attempted){
            const stop=call(c.pgCtl,['-D',data,'-m','fast','-w','-t','20','stop']);
            stopped=stop.status===0;
        }
        if(!attempted||stopped)await rm(work,{recursive:true,force:true});
        else throw fail('local_cluster_stop_unconfirmed'); // preserve exact folder for reconciliation
    }
}
