// Local-only storage for owner keys and temporary restore credentials.
// POSIX mode bits do not describe Windows ACLs. Never write a secret into an
// unverified Windows directory, or accept a key simply because chmod succeeded.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {constants} from 'node:fs';
import {lstat,realpath,mkdir,open,unlink} from 'node:fs/promises';
import {dirname,resolve,win32} from 'node:path';
const exec=promisify(execFile);
const fail=()=>new Error('Owner-private storage not verified. Use a new private local folder; no secret was sent.');
const check=x=>{if(!x)throw fail();};

// PowerShell 5.1 uses the native NTFS/ReFS security APIs. Input is an environment
// value, never interpolated into executable script. Only a fixed success marker
// is returned; neither ACL identities nor file contents leave the local helper.
export const WINDOWS_PRIVATE_STORAGE_SCRIPT=String.raw`
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
try {
  $path=[IO.Path]::GetFullPath($env:MRNODE_STORAGE_PATH)
  $op=$env:MRNODE_STORAGE_OP
  if ($path -ne $env:MRNODE_STORAGE_PATH -or $path -notmatch '^[A-Za-z]:\\[^:]+$') { throw 'path' }
  $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
  if (($drive.DriveType -ne [IO.DriveType]::Fixed -and $drive.DriveType -ne [IO.DriveType]::Removable) -or $drive.DriveFormat -notin @('NTFS','ReFS')) { throw 'filesystem' }
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
  $sidType=[Security.Principal.SecurityIdentifier]
  $trusted=@($sid.Value,'S-1-5-18','S-1-5-32-544')
  $ancestorTrusted=@($trusted)
  try { $ancestorTrusted+=([Security.Principal.NTAccount]::new('NT SERVICE','TrustedInstaller').Translate($sidType).Value) } catch { }
  $danger=[Security.AccessControl.FileSystemRights]'Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership,WriteAttributes,WriteExtendedAttributes'
  $full=[Security.AccessControl.FileSystemRights]::FullControl
  $inherit=[Security.AccessControl.InheritanceFlags]'ContainerInherit,ObjectInherit'
  function Check-PathChain([string]$p) {
    $current=Get-Item -LiteralPath $p -Force
    while ($null -ne $current) {
      if (($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'reparse' }
      # A safe child ACL is not enough if an ordinary user can rename a
      # parent via DELETE_CHILD or change an ancestor's permissions/reparse data.
      if ($current -is [IO.DirectoryInfo]) {
        $ancestorAcl=Get-Acl -LiteralPath $current.FullName
        if ($ancestorAcl.GetOwner($sidType).Value -notin $ancestorTrusted) { throw 'ancestor owner' }
        foreach ($entry in $ancestorAcl.GetAccessRules($true,$true,$sidType)) {
          if ($entry.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and
              $entry.IdentityReference.Value -notin $ancestorTrusted -and
              ($entry.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0 -and
              ($entry.FileSystemRights -band $danger) -ne 0) { throw 'ancestor acl' }
        }
        $current=$current.Parent
      } else { $current=$current.Directory }
    }
  }
  function Check-Acl([string]$p,[bool]$container,[bool]$protected) {
    Check-PathChain $p
    $item=Get-Item -LiteralPath $p -Force
    if ([bool]$item.PSIsContainer -ne $container) { throw 'kind' }
    $acl=Get-Acl -LiteralPath $p
    if ($acl.GetOwner($sidType).Value -ne $sid.Value -or ($protected -and -not $acl.AreAccessRulesProtected)) { throw 'owner' }
    $rules=$acl.GetAccessRules($true,$true,$sidType)
    $self=$false
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or $rule.IdentityReference.Value -notin $trusted) { throw 'acl' }
      if ($rule.IdentityReference.Value -eq $sid.Value -and ($rule.FileSystemRights -band $full) -eq $full -and ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -eq 0) {
        if (-not $container -or -not $protected -or ($rule.InheritanceFlags -band $inherit) -eq $inherit) { $self=$true }
      }
    }
    if (-not $self) { throw 'self' }
  }
  $parent=[IO.Path]::GetDirectoryName($path)
  if ($op -eq 'create') {
    # Parent must already exist and be owner-controlled. No chain creation,
    # ACL repair, overwrite, or secret bytes written by this operation.
    Check-Acl $parent $true $false
    if (Test-Path -LiteralPath $path) { throw 'exists' }
    $security=[Security.AccessControl.DirectorySecurity]::new()
    $security.SetOwner($sid)
    $security.SetAccessRuleProtection($true,$false)
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$full,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
    [void][IO.Directory]::CreateDirectory($path,$security)
    Check-Acl $path $true $true
  } elseif ($op -eq 'directory') {
    Check-Acl $path $true $true
  } elseif ($op -eq 'file') {
    Check-Acl $parent $true $true
    Check-Acl $path $false $false
  } else { throw 'operation' }
  [Console]::WriteLine('MRNODE_PRIVATE_OK')
  exit 0
} catch { exit 1 }
`;

/** Only local drive-qualified paths (no device/UNC paths, ADS or trailing alias components). */
export function validateWindowsPrivatePath(path){
    check(typeof path==='string'&&/^[a-zA-Z]:\\[^:\x00-\x1f<>"|?*]+$/.test(path)&&win32.normalize(path)===path&&!path.endsWith('\\'));
    const parts=path.slice(3).split('\\');
    check(parts.every(p=>p&&p!=='.'&&p!=='..'&&!/[ .]$/.test(p)&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)));
    return path;
}
/** @param {string} path @param {string} operation
 * @param {{execImpl?:(file:string,args:string[],options:{shell:boolean,windowsHide:boolean,timeout:number,maxBuffer:number,encoding:'utf8',env:Record<string,string>})=>Promise<{stdout:string}>,systemRoot?:string}} [options]
 */
export async function runWindowsPrivateCheck(path,operation,{execImpl=exec,systemRoot=process.env.SystemRoot}={}){
    try{
        validateWindowsPrivatePath(path);check(['create','directory','file'].includes(operation));
        check(typeof systemRoot==='string'&&/^[a-zA-Z]:\\Windows$/i.test(systemRoot));
        const executable=win32.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
        const {stdout}=await execImpl(executable,['-NoLogo','-NoProfile','-NonInteractive','-Command',WINDOWS_PRIVATE_STORAGE_SCRIPT],{
            shell:false,windowsHide:true,timeout:15000,maxBuffer:4096,encoding:'utf8',
            env:{SystemRoot:systemRoot,WINDIR:systemRoot,MRNODE_STORAGE_PATH:path,MRNODE_STORAGE_OP:operation},
        });
        check(stdout.trim()==='MRNODE_PRIVATE_OK');
    }catch{throw fail();}
}

async function posixPathChain(path){
    let current=path;
    for(;;){
        const info=await lstat(current);check(info.isDirectory()&&!info.isSymbolicLink()&&[0,process.getuid?.()].includes(info.uid)&&
            ((info.mode&0o022)===0||(info.mode&0o1000)!==0));
        const parent=dirname(current);if(parent===current)return;current=parent;
    }
}
async function posixDirectory(path){
    await posixPathChain(path);
    const info=await lstat(path);
    check(info.isDirectory()&&!info.isSymbolicLink()&&(info.mode&0o077)===0&&info.uid===process.getuid?.()&&await realpath(path)===path);
}
async function directoryCheck(path){
    if(process.platform==='win32')await runWindowsPrivateCheck(path,'directory');
    else await posixDirectory(path);
}
export async function createOwnerPrivateFolder(path){
    const target=resolve(path);
    try{
        if(process.platform==='win32')await runWindowsPrivateCheck(target,'create');
        else{
            // mkdir creates a fresh restrictive directory atomically. No recursive
            // create, no pre-existing directory and no chmod of user's files.
            const parent=dirname(target),info=await lstat(parent);await posixPathChain(parent);
            check(info.isDirectory()&&!info.isSymbolicLink()&&await realpath(parent)===parent&&
                ((info.uid===process.getuid?.()&&(info.mode&0o022)===0)||((info.mode&0o1000)!==0)));
            await mkdir(target,{mode:0o700});await posixDirectory(target);
        }
        return target;
    }catch{throw fail();}
}
export async function assertOwnerPrivateFile(path){
    const target=resolve(path);
    await directoryCheck(dirname(target));
    const info=await lstat(target);
    check(info.isFile()&&!info.isSymbolicLink()&&info.nlink===1);
    if(process.platform==='win32')await runWindowsPrivateCheck(target,'file');
    else check(info.uid===process.getuid?.()&&(info.mode&0o077)===0&&await realpath(target)===target);
    return target;
}
export async function readOwnerPrivateFile(path,max){
    const target=await assertOwnerPrivateFile(path);
    const file=await open(target,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
    try{
        const info=await file.stat();check(info.isFile()&&info.nlink===1&&info.size<=max);
        if(process.platform!=='win32')check(info.uid===process.getuid?.()&&(info.mode&0o077)===0);
        return await file.readFile();
    }finally{await file.close();}
}
export async function assertOwnerPrivateDestination(path){
    const target=resolve(path);await directoryCheck(dirname(target));
    if(process.platform==='win32')validateWindowsPrivatePath(target);
    const exists=await lstat(target).then(()=>true,e=>{if(e?.code==='ENOENT')return false;throw e;});
    check(!exists);return target;
}
export async function writeOwnerPrivateFile(path,body){
    const target=await assertOwnerPrivateDestination(path);
    let created=false,file;
    try{
        file=await open(target,'wx',0o600);created=true;
        await file.writeFile(body);await file.close();file=null;
        await assertOwnerPrivateFile(target);
    }catch{
        if(file)await file.close().catch(()=>{});
        if(created)await unlink(target).catch(()=>{});
        throw fail();
    }
}
