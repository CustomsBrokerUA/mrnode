// @vitest-environment node
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {readPinnedRestoreCa} from '../../../scripts/restore-verified-database-backup.mjs';
const digest=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
it('accepts a bounded larger exact-hash CA bundle and rejects mismatch, empty and oversized before restore',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mrnode-pinned-ca-'));
 try{
   const path=join(root,'ca.pem'),bundle=Buffer.alloc(227784,65);
   await writeFile(path,bundle,{mode:0o600});expect(await readPinnedRestoreCa(path,digest(bundle))).toEqual(bundle);
   await expect(readPinnedRestoreCa(path,'a'.repeat(64))).rejects.toThrow();
   const empty=Buffer.alloc(0);await writeFile(path,empty);await expect(readPinnedRestoreCa(path,digest(empty))).rejects.toThrow();
   const huge=Buffer.alloc(1024*1024+1,66);await writeFile(path,huge);await expect(readPinnedRestoreCa(path,digest(huge))).rejects.toThrow();
 }finally{await rm(root,{recursive:true,force:true});}
});
