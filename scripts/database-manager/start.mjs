// Windows owner-side start. File is DPAPI-encrypted by the same Windows user.
// No command-line secrets, no browser-supplied database credentials or URLs.
import {spawnSync} from 'node:child_process';
import {createReadStream} from 'node:fs';
import {stageVerifiedDatabaseBackup} from '../../src/lib/simple-database-backup/envelope-validator.mjs';
import {createPublicKey,randomBytes} from 'node:crypto';
import {readFile,lstat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {createRegistry} from './registry.mjs';
import {createPostgresOperator} from './postgres-operator.mjs';
import {createRenderOperator} from './render-operator.mjs';
import {createRecoveryArchiveStore} from './archive-store.mjs';
import {createCoordinator} from './coordinator.mjs';
import {createLoopbackServer} from './loopback.mjs';
import {withLocalRecovery} from './local-recovery.mjs';
import {readOwnerPrivateFile,assertOwnerPrivateFile,writeOwnerPrivateFile} from './owner-private-storage.mjs';
async function loadConfig(path){
    if(process.platform!=='win32'||!isAbsolute(path))throw Error('Windows owner configuration required');
    const enc=await readOwnerPrivateFile(path,65536);
    const powershell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    // ConvertTo-SecureString consumes DPAPI ciphertext over stdin; return decrypted JSON to this isolated process only.
    const script="$ErrorActionPreference='Stop';$s=ConvertTo-SecureString -String ([Console]::In.ReadToEnd().Trim());$p=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s);try{[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($p))}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($p)}";
    const out=spawnSync(powershell,['-NoProfile','-NonInteractive','-Command',script],{input:enc,env:{SystemRoot:process.env.SystemRoot,WINDIR:process.env.SystemRoot},stdio:['pipe','pipe','ignore'],windowsHide:true,maxBuffer:65536,timeout:15000});
    enc.fill(0);
    if(out.status!==0||!out.stdout)throw Error('configuration unavailable');
    try{return JSON.parse(out.stdout.toString('utf8'));}finally{out.stdout.fill(0);}
}
async function main(path,mode,emergencyFile){
    const c=await loadConfig(path);
    if(!isAbsolute(c.registryPath)||!isAbsolute(c.archiveSignerPath)||!isAbsolute(c.ageIdentityFile)||!isAbsolute(c.recoveryArchiveDirectory)||typeof c.ownerId!=='string'||typeof c.ownerEmail!=='string'||!c.origin)throw Error('configuration invalid');
    await assertOwnerPrivateFile(c.ageIdentityFile);
    const signer=createPublicKey(await readFile(await assertOwnerPrivateFile(c.archiveSignerPath)));
    if(signer.asymmetricKeyType!=='ed25519')throw Error('signer invalid');
    const remote=createPostgresOperator(c.postgres),registry=createRegistry(c.registryPath);
    const provider=createRenderOperator({...c.render,archiveSigner:signer,webOrigin:c.origin,host:c.postgres.host,port:c.postgres.port});
    if(mode==='--initialize'){
        const initial=remote.identity(c.postgres.initialDatabaseName);
        if(!initial?.enabled||initial.oid!==c.postgres.initialDatabaseOid)throw Error('initial identity uncertain');
        const active={id:'db_'+randomBytes(10).toString('hex'),name:initial.name,oid:initial.oid,role:c.initialRuntimeRole,label:'Робоча база',revision:0,state:'active',managed:true,retentionHold:false};
        await provider.assertActive(active);
        await writeOwnerPrivateFile(c.registryPath,JSON.stringify({version:1,revision:0,activeDatabaseId:active.id,primaryDatabaseId:active.id,entries:[active],schemaManifest:remote.manifest(active),usedNonces:[],pending:null,recovery:null}));
    }
    if(mode==='--emergency-restore'){
        if(!isAbsolute(emergencyFile??''))throw Error('backup path required');
        const info=await lstat(emergencyFile);
        if(!info.isFile()||info.isSymbolicLink())throw Error('invalid backup file');
        const rl=createInterface({input:process.stdin,output:process.stdout});
        try{
            const answer=await rl.question('Аварійне відновлення створить окрему закриту БД без старих доступів. Для підтвердження введи ТАК: ');
            if(answer.trim()!=='ТАК')return;
        }finally{rl.close();}
        const staged=await stageVerifiedDatabaseBackup(createReadStream(emergencyFile),{trustedSigner:signer});
        try{
            await registry.exclusive(async(r,save)=>{
                if(r.pending||!r.schemaManifest)throw Error('offline manifest unavailable; reconcile first');
                remote.checkRestoreHeadroom(null,staged.bytes);
                r.pending={kind:'emergency-restore',phase:'provisioning'};await save(r);
                const outcome=await remote.restore({archiveStream:createReadStream(staged.path),signer,ageIdentityFile:c.ageIdentityFile,expectedHash:staged.ciphertextSha256,expectedBytes:staged.bytes,expectedManifest:r.schemaManifest,capacitySource:null,allocated:async(a)=>{r.pending.allocated=a;await save(r);},prepared:async(target)=>{r.pending.prepared={name:target.name,oid:target.oid};await save(r);}});
                remote.quarantineEmergency(outcome.target);
                r.entries.push({id:'emergency_'+randomBytes(8).toString('hex'),label:'Аварійна копія — доступи заблоковано',name:outcome.target.name,oid:outcome.target.oid,ownerRole:outcome.target.ownerRole,role:null,state:'restored',revision:r.revision+1,managed:false,retentionHold:true,emergency:true});
                r.revision++;r.pending=null;await save(r);
            });
            console.log('Створено окрему аварійну БД. Паролі, Google-вхід, митні токени та членство заблоковано. Не підключай її без окремої перевірки прав.');
        }finally{await staged.release();}
        return;
    }
    const archiveStore=await createRecoveryArchiveStore(c.recoveryArchiveDirectory,signer);
    const confirmLocal=async({kind,sourceLabel,targetLabel})=>{
        const names={restore:'відновити окрему копію',switch:'перемкнути робочу базу',promote:'закріпити активну базу',delete:'незворотно видалити копію'};
        const rl=createInterface({input:process.stdin,output:process.stdout});
        try{
            const answer=await rl.question('Підтверди на цьому ПК: '+names[kind]+'. '+sourceLabel+' → '+targetLabel+'. Введи ТАК: ',{signal:AbortSignal.timeout(90000)});
            return answer.trim()==='ТАК';
        }catch{return false;}finally{rl.close();}
    };
    const coordinator=createCoordinator({registry,remote,archiveStore,provider,signer,ownerId:c.ownerId,ownerEmail:c.ownerEmail,ageIdentityFile:c.ageIdentityFile,confirmLocal,withRecoveryLocal:fn=>withLocalRecovery(c.localRecovery,fn)});
    // Before offering any management button, check independent registry and actual deployment.
    const state=await registry.read();if(state.pending)console.log('Незавершена операція. Нові дії заблоковано; потрібна звірка.');
    else await provider.assertActive(state.entries.find(e=>e.id===state.activeDatabaseId));
    const server=createLoopbackServer({coordinator,origin:c.origin});
    await server.start();
    console.log('MRNode: локальний помічник запущений. Введи цей одноразовий код у своєму кабінеті:');
    console.log(server.pairing);
    console.log('Не надсилай код або ключі стороннім особам. Закрий це вікно після завершення.');
    process.once('SIGINT',async()=>{await server.close();process.exit(0);});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
    main(process.argv[2],process.argv[3],process.argv[4]).catch(()=>{console.error('Локальний помічник не запущено. Перевір налаштування та захищений реєстр. Нічого не повторюй автоматично.');process.exitCode=1;});
}
