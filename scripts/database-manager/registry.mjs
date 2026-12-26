// The local registry is the source of truth across app/database replacements.
import {open,readFile,rename,unlink,lstat} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {assertOwnerPrivateFile} from './owner-private-storage.mjs';
import {isAbsolute,dirname,join} from 'node:path';
const bad=()=>Error('registry_invalid');
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(v);
const rev=v=>Number.isSafeInteger(v)&&v>=0&&v<2147483647;
export function validateRegistry(r){
    if(!r||r.version!==1||!rev(r.revision)||!id(r.activeDatabaseId)||!id(r.primaryDatabaseId)||!Array.isArray(r.entries)||!r.entries.length||r.entries.length>30||!Array.isArray(r.usedNonces)||r.usedNonces.length>10000)throw bad();
    const names=new Set(),ids=new Set(),oids=new Set();
    for(const e of r.entries){
        if(!id(e.id)||!id(e.name)||typeof e.oid!=='string'||!/^\d+$/.test(e.oid)||typeof e.label!=='string'||!e.label.trim()||e.label.length>100||/[\x00-\x1f]/.test(e.label)||!rev(e.revision)||!['active','restored','retired','restoring','deleting'].includes(e.state)||typeof e.managed!=='boolean'||typeof e.retentionHold!=='boolean'||names.has(e.name)||ids.has(e.id)||oids.has(e.oid))throw bad();
        names.add(e.name);ids.add(e.id);oids.add(e.oid);
        if(e.state==='active'&&!id(e.role))throw bad();
    }
    if(!r.entries.some(e=>e.id===r.primaryDatabaseId&&['active','retired'].includes(e.state))||r.entries.filter(e=>e.state==='active').length!==1||!r.entries.some(e=>e.id===r.activeDatabaseId&&e.state==='active'))throw bad();
    if(r.usedNonces.some(n=>typeof n!=='string'||!/^[a-f0-9]{64}$/.test(n)))throw bad();
    return r;
}
export function publicCatalog(r){
    validateRegistry(r);
    return {revision:r.revision,activeDatabaseId:r.activeDatabaseId,primaryDatabaseId:r.primaryDatabaseId,busyOperation:!!r.pending,entries:r.entries.map(({id,label,revision,state,managed,retentionHold})=>({id,label,revision,state,managed,retentionHold})),recoveryVerifiedAt:r.recovery?.checkedAt??null};
}
export function createRegistry(path){
    if(!isAbsolute(path))throw bad();
    const lockPath=path+'.lock';
    async function read(){
        await assertOwnerPrivateFile(path);
        const st=await lstat(path);if(!st.isFile()||st.isSymbolicLink()||st.size>1024*1024)throw bad();
        return validateRegistry(JSON.parse(await readFile(path,'utf8')));
    }
    async function write(r){
        validateRegistry(r);
        const tmp=join(dirname(path),'.registry-'+randomBytes(12).toString('hex'));
        const f=await open(tmp,'wx',0o600);
        try{await f.writeFile(JSON.stringify(r));await f.sync();}finally{await f.close();}
        try{await rename(tmp,path);}catch(e){await unlink(tmp).catch(()=>{});throw e;}
    }
    async function exclusive(fn){
        // A crash must leave pending state/lock for owner reconciliation, never auto-retry.
        const lock=await open(lockPath,'wx',0o600);
        try{return await fn(await read(),write);}
        finally{await lock.close();await unlink(lockPath);}
    }
    return {read,exclusive};
}
