// Native Render build only, opt-in. The artifact hash is pinned from Debian's
// signed Bookworm release index; no unverified installer or elevated privileges.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const enabled=process.env.MRNODE_SIMPLE_BACKUP_INSTALL_TOOLS==='1';
if(enabled){
    const url='https://deb.debian.org/debian/pool/main/a/age/age_1.1.1-1+b3_amd64.deb';
    const expected='574664c44f1c69ec9cb8f6f25ae3eaba647c923f62b65cca5086c899c1c26e09';
    const cwd=process.cwd(), output=join(cwd,'.mrnode-backup-tools');
    let tmp,stage='platform';
    try {
        if(process.platform!=='linux'||process.arch!=='x64')throw new Error('Unsupported backup tool platform');
        tmp=mkdtempSync(join(cwd,'.mrnode-backup-install-'));
        const pkg=join(tmp,'age.deb'),extracted=join(tmp,'extract');
        const env={PATH:'/usr/bin:/bin',HOME:tmp,LANG:'C'};
        // Only transport configuration, never app credentials; honor managed build proxy and trust.
        for(const k of ['HTTPS_PROXY','HTTP_PROXY','NO_PROXY','https_proxy','http_proxy','no_proxy','SSL_CERT_FILE','SSL_CERT_DIR','CURL_CA_BUNDLE'])if(process.env[k])env[k]=process.env[k];
        stage='download';
        execFileSync('/usr/bin/curl',['--fail','--silent','--show-error','--proto','=https','--tlsv1.2','--max-time','60','--max-filesize','1406132','--output',pkg,url],{env,stdio:'ignore',timeout:65000});
        stage='checksum';
        if(createHash('sha256').update(readFileSync(pkg)).digest('hex')!==expected)throw new Error('Backup tool checksum mismatch');
        stage='extract';
        mkdirSync(extracted);execFileSync('/usr/bin/dpkg-deb',['-x',pkg,extracted],{env,stdio:'ignore',timeout:30000});
        stage='version';
        const bin=join(extracted,'usr','bin','age');
        if(!lstatSync(bin).isFile()||execFileSync(bin,['--version'],{encoding:'utf8',env,timeout:3000}).trim()!=='1.1.1')throw new Error('Unexpected backup tool');
        stage='install';
        if(existsSync(output)){if(!lstatSync(output).isDirectory()||lstatSync(output).isSymbolicLink())throw new Error('Unsafe tool directory');}
        else mkdirSync(output,{mode:0o700});
        const staged=join(tmp,'age-ready');copyFileSync(bin,staged);chmodSync(staged,0o700);
        renameSync(staged,join(output,'age'));
        console.log('MRNODE_AGE_INSTALL_PASS age=1.1.1 verified_debian_package');
    }catch{
        console.error('MRNode backup tool setup failed at '+stage+'; refusing to build an enabled backup service.');
        process.exitCode=1;
    }finally{if(tmp)rmSync(tmp,{recursive:true,force:true});}
}
