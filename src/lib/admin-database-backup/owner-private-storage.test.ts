// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,chmod,lstat,rm,symlink,link,writeFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir,homedir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {generateOfflineOwnerIdentity,requestOfflineRecoveryPlan} from '../../../scripts/mrnode-offline-owner.mjs';
import {assertOwnerPrivateDestination,assertOwnerPrivateFile,createOwnerPrivateFolder,readOwnerPrivateFile,writeOwnerPrivateFile,runWindowsPrivateCheck,validateWindowsPrivatePath,WINDOWS_PRIVATE_STORAGE_SCRIPT} from '../../../scripts/owner-private-storage.mjs';
const windows=process.platform==='win32';
it('Windows private storage path is drive-local and rejects alternate streams, reparse namespaces and alias components',()=>{
    expect(validateWindowsPrivatePath('C:\\Users\\Owner\\Private Folder\\plan.json')).toBe('C:\\Users\\Owner\\Private Folder\\plan.json');
    for(const invalid of ['relative\\key','C:key','\\\\server\\share\\key','\\\\?\\C:\\x\\key','C:\\path\\key:stream','C:\\x\\..\\key','C:\\x\\a.','C:\\x\\a ','C:\\x\\CON.pem','C:\\x\\LPT1','C:\\x\\foo*','C:\\x\\key\n'])expect(()=>validateWindowsPrivatePath(invalid)).toThrow();
});
it('Windows ACL verifier uses only fixed local PowerShell, no shell, no inherited environment, no path interpolation',async()=>{
    const path='C:\\Users\\Owner\\Private; Write-Output evil\\plan.json',execImpl=vi.fn(async()=>({stdout:'MRNODE_PRIVATE_OK\r\n'}));
    await runWindowsPrivateCheck(path,'file',{execImpl,systemRoot:'C:\\Windows'});
    const [file,args,opts]=execImpl.mock.calls[0] as unknown as [string,string[],{env:Record<string,string>;shell:boolean;timeout:number}];
    expect(file).toBe('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args).toContain('-NoProfile');expect(args).toContain('-NonInteractive');expect(args.at(-1)).toBe(WINDOWS_PRIVATE_STORAGE_SCRIPT);
    expect(args.join(' ')).not.toContain(path);expect(opts.env).toEqual({SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',MRNODE_STORAGE_PATH:path,MRNODE_STORAGE_OP:'file'});
    expect(opts.shell).toBe(false);expect(opts.timeout).toBe(15000);
    expect(WINDOWS_PRIVATE_STORAGE_SCRIPT).toContain('SetAccessRuleProtection($true,$false)');
    expect(WINDOWS_PRIVATE_STORAGE_SCRIPT).toContain('ReparsePoint');expect(WINDOWS_PRIVATE_STORAGE_SCRIPT).toContain('AreAccessRulesProtected');
});
it('unknown Windows verification, missing trusted executable and non-local destination all fail before secret access',async()=>{
    const path='C:\\Users\\Owner\\Safe\\p.json';
    for(const stdout of ['', 'MRNODE_PRIVATE_OK\r\nUNEXPECTED'])await expect(runWindowsPrivateCheck(path,'file',{execImpl:async()=>({stdout}),systemRoot:'C:\\Windows'})).rejects.toThrow('Owner-private storage not verified');
    const execImpl=vi.fn(async()=>{throw Error('sensitive file information')});
    await expect(runWindowsPrivateCheck(path,'file',{execImpl,systemRoot:'C:\\Windows'})).rejects.toThrow(/^Owner-private storage not verified/);
    expect(execImpl).toHaveBeenCalledOnce();
    execImpl.mockClear();await expect(runWindowsPrivateCheck(path,'file',{execImpl,systemRoot:'C:\\intruder'})).rejects.toThrow();expect(execImpl).not.toHaveBeenCalled();
    await expect(runWindowsPrivateCheck('\\\\server\\share\\key','file',{execImpl,systemRoot:'C:\\Windows'})).rejects.toThrow();expect(execImpl).not.toHaveBeenCalled();
});
it.runIf(!windows)('real POSIX secret writes require owner-only directory, no overwrite, symlinks or hardlinks',async()=>{
    const root=await mkdtemp(join(tmpdir(),'mrnode-owner-storage-'));
    try{
        const safe=await createOwnerPrivateFolder(join(root,'safe')),path=join(safe,'key.pem');
        await writeOwnerPrivateFile(path,Buffer.from('fictional-local-key'));
        expect((await lstat(safe)).mode&0o777).toBe(0o700);expect((await lstat(path)).mode&0o777).toBe(0o600);
        expect((await readOwnerPrivateFile(path,100)).toString()).toBe('fictional-local-key');
        await expect(writeOwnerPrivateFile(path,'replacement')).rejects.toThrow();expect(await readFile(path,'utf8')).toBe('fictional-local-key');
        await expect(readOwnerPrivateFile(path,1)).rejects.toThrow();
        await chmod(path,0o644);await expect(readOwnerPrivateFile(path,100)).rejects.toThrow();await chmod(path,0o600);
        const hard=join(safe,'hard.pem');await link(path,hard);await expect(readOwnerPrivateFile(path,100)).rejects.toThrow();await rm(hard);
        const sym=join(safe,'sym.pem');await symlink(path,sym);await expect(readOwnerPrivateFile(sym,100)).rejects.toThrow();
        const shared=join(root,'shared');await mkdir(shared,{mode:0o777});await chmod(shared,0o777);
        const nested=join(shared,'nested');await mkdir(nested,{mode:0o700});await expect(writeOwnerPrivateFile(join(nested,'unsafe.json'),'fixture')).rejects.toThrow();
        const weak=join(root,'weak');await mkdir(weak,{mode:0o755});await expect(writeOwnerPrivateFile(join(weak,'password.json'),'fake')).rejects.toThrow();
        expect(await lstat(join(weak,'password.json')).then(()=>true,()=>false)).toBe(false);
        await expect(generateOfflineOwnerIdentity(join(weak,'private.pem'),join(weak,'public.pem'))).rejects.toThrow();
        expect(await lstat(join(weak,'private.pem')).then(()=>true,()=>false)).toBe(false);
        const fetchImpl=vi.fn();await expect(requestOfflineRecoveryPlan({privatePath:path,archivePath:join(root,'backup'),operatorOrigin:'https://operator.fixture.invalid',installationId:randomUUID(),planPath:join(weak,'plan.json'),operatorPublicPath:join(root,'operator.pem'),archivePublicPath:join(root,'archive.pem'),fetchImpl})).rejects.toThrow();expect(fetchImpl).not.toHaveBeenCalled();
    }finally{await rm(root,{recursive:true,force:true});}
});
// Real Windows test is available for a later explicitly isolated owner PC run.
// Linux CI deliberately cannot claim a native NTFS ACL observation.
it.runIf(windows)('actual Windows owner-private folder and secret file round-trip',async()=>{
    const path=join(homedir(),`MRNode-QA-Private-${randomUUID()}`);
    try{
        await createOwnerPrivateFolder(path);
        const key=join(path,'private.pem');await writeOwnerPrivateFile(key,'fictional-local-key');
        expect(await assertOwnerPrivateFile(key)).toBe(key);expect((await readOwnerPrivateFile(key,100)).toString()).toBe('fictional-local-key');
        await expect(assertOwnerPrivateDestination(key)).rejects.toThrow();
        await expect(createOwnerPrivateFolder(path)).rejects.toThrow();
    }finally{await rm(path,{recursive:true,force:true});}
});
