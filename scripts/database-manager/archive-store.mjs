import {copyFile,lstat,realpath} from 'node:fs/promises';
import {createReadStream,constants} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {assertOwnerPrivateFile,assertOwnerPrivateDestination} from './owner-private-storage.mjs';
import {stageVerifiedDatabaseBackup} from '../../src/lib/simple-database-backup/envelope-validator.mjs';
const valid=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
export async function createRecoveryArchiveStore(directory,signer){
    if(!isAbsolute(directory))throw Error('protected_folder_required');
    const root=await realpath(directory);
    const state=await lstat(directory);if(!state.isDirectory()||state.isSymbolicLink())throw Error('protected_folder_required');
    const path=h=>{if(!valid(h))throw Error('invalid_archive_hash');return join(root,h+'.mrnode');};
    async function verifyExisting(h){
        const filename=path(h);await assertOwnerPrivateFile(filename);const st=await lstat(filename);
        if(!st.isFile()||st.isSymbolicLink())throw Error('missing_recovery_archive');
        const check=await stageVerifiedDatabaseBackup(createReadStream(filename),{trustedSigner:signer});
        try{if(check.ciphertextSha256!==h)throw Error('invalid_recovery_archive');return {filename,bytes:check.bytes};}
        finally{await check.release();}
    }
    async function retain(stream,h,bytes){
        const staged=await stageVerifiedDatabaseBackup(stream,{trustedSigner:signer});
        try{
            if(staged.ciphertextSha256!==h||staged.bytes!==bytes)throw Error('archive_identity_mismatch');
            const exists=await lstat(path(h)).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
            if(!exists){await assertOwnerPrivateDestination(path(h));await copyFile(staged.path,path(h),constants.COPYFILE_EXCL);}
            return await verifyExisting(h);
        }finally{await staged.release();}
    }
    return {retain,verifyExisting};
}
