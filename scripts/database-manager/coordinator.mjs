import {verifyTicket} from '../../src/lib/database-management/tickets.mjs';
import {publicCatalog} from './registry.mjs';
import {randomBytes} from 'node:crypto';
import {createReadStream} from 'node:fs';
const fail=code=>Object.assign(Error(code),{code});
const recent=(r,e,now)=>r.recovery&&r.recovery.id===e.id&&r.recovery.revision===e.revision&&r.recovery.checkedAt<=now&&now-r.recovery.checkedAt<=30*60_000;
const publicError=e=>typeof e?.code==='string'&&/^[a-z_]{1,80}$/.test(e.code)?e.code:'operation_unconfirmed';

export function createCoordinator({registry,remote,withRecoveryLocal,archiveStore,provider,signer,ownerId,ownerEmail,ageIdentityFile,confirmLocal,now=Date.now}){
    async function execute(envelope,archiveStream){
        const t=verifyTicket(envelope,signer,now()),i=t.intent;
        if(t.ownerId!==ownerId)throw fail('owner_mismatch');
        return registry.exclusive(async(r,save)=>{
            if(r.pending||r.usedNonces.includes(t.nonce))throw fail('operation_pending_or_replayed');
            const active=r.entries.find(e=>e.id===r.activeDatabaseId);
            if(i.catalogRevision!==r.revision||i.activeDatabaseId!==active.id||i.activeRevision!==active.revision||
                t.source.name!==active.name||t.source.oid!==active.oid||t.source.role!==active.role)throw fail('stale_catalog');
            if(!remote.exact(active).enabled)throw fail('active_connection_unconfirmed');
            remote.assertCurrentOwner(active,t.ownerId,ownerEmail,t.sessionVersion);
            const target='targetId' in i?r.entries.find(e=>e.id===i.targetId):null;
            if(target&&target.revision!==i.targetRevision)throw fail('stale_target');
            if(['switch','promote','delete'].includes(i.kind)&&(!target||!target.managed||target.id===active.id||!['restored','retired'].includes(target.state)))throw fail('protected_database');
            if(['restore','verify'].includes(i.kind)&&!archiveStream)throw fail('missing_backup');
            if(i.kind==='restore')remote.checkRestoreHeadroom(active,i.fileBytes);
            if(['switch','promote','delete'].includes(i.kind)){
                if(!recent(r,active,now()))throw fail('fresh_backup_required');
                await archiveStore.verifyExisting(r.recovery.hash);
                if(i.kind!=='switch'&&target?.protectedSnapshot)await archiveStore.verifyExisting(target.protectedSnapshot);
            }
            if(i.kind==='promote'&&(!target.retentionHold||target.state!=='retired'||!target.protectedSnapshot))throw fail('protected_database');
            if(i.kind==='delete'&&(target.id===r.primaryDatabaseId||target.retentionHold||(target.state==='retired'&&!target.protectedSnapshot)))throw fail('protected_database');
            if(target&&(remote.exact(target).enabled||remote.sessions(target)!==0))throw fail('target_not_isolated');
            if(['switch','promote','delete'].includes(i.kind))await provider.assertActive(active);
            if(i.kind!=='verify'){
                if(typeof confirmLocal!=='function'||!await confirmLocal({kind:i.kind,sourceLabel:active.label,targetLabel:target?.label??'нова копія'})||now()>=t.expiresAt)throw fail('local_confirmation_required');
            }
            remote.assertCurrentOwner(active,t.ownerId,ownerEmail,t.sessionVersion);
            // Independent registry reservation and replay fence precede any effect.
            r.usedNonces.push(t.nonce);
            r.pending={kind:i.kind,nonce:t.nonce,phase:'reserved',targetId:target?.id??null};
            await save(r);
            try{
                if(i.kind==='restore'||i.kind==='verify'){
                    const schema=remote.manifest(active);r.schemaManifest=schema;const beforeAccess=remote.accessFingerprint(active),beforeData=remote.dataFingerprint(active);
                    const retained=i.kind==='verify'?await archiveStore.retain(archiveStream,i.fileHash,i.fileBytes):null;
                    const perform=async op=>{
                        r.pending.phase='provisioning';await save(r);
                        const restored=await op.restore({archiveStream:retained?createReadStream(retained.filename):archiveStream,signer,ageIdentityFile,expectedHash:i.fileHash,expectedBytes:i.fileBytes,expectedManifest:schema,capacitySource:i.kind==='restore'?active:null,allocated:async(a)=>{r.pending.allocated=a;await save(r);},prepared:async(e)=>{
                            r.pending={...r.pending,phase:'restoring',prepared:{name:e.name,oid:e.oid,ownerRole:e.ownerRole},local:i.kind==='verify'};await save(r);
                        }});
                        if(i.kind==='verify'){
                            if(restored.access!==beforeAccess||restored.data!==beforeData||remote.accessFingerprint(active)!==beforeAccess||remote.dataFingerprint(active)!==beforeData)throw fail('backup_does_not_match_current_data');
                            op.drop(restored.target,null);
                            r.recovery={id:active.id,revision:active.revision,checkedAt:now(),hash:i.fileHash,data:beforeData,access:beforeAccess};
                        }else{
                            const e=restored.target;
                            r.entries.push({id:'copy_'+randomBytes(10).toString('hex'),label:'Відновлена копія '+new Date(now()).toISOString().slice(0,10),name:e.name,oid:e.oid,ownerRole:e.ownerRole,role:null,revision:r.revision+1,state:'restored',managed:true,retentionHold:false,archiveHash:i.fileHash});
                        }
                    };
                    if(i.kind==='verify'){
                        if(typeof withRecoveryLocal!=='function')throw fail('independent_restore_unavailable');
                        await withRecoveryLocal(async op=>{
                            if(!op.localOnly||op===remote)throw fail('independent_restore_unavailable');await perform(op);
                        });
                    }else await perform(remote);
                }else if(i.kind==='switch'){
                    // Provider validates exact live service and source URL before suspending it.
                    await provider.assertActive(active);
                    r.pending.phase='stopping';await save(r);
                    await provider.stop(active);
                    if(remote.sessions(active)!==0){
                        // Nothing has been unfenced, provisioned or switched yet. Do not terminate
                        // residual sessions; prove the provider still points to the exact original
                        // database and that the target remains isolated before resuming.
                        await provider.assertStopped(active);
                        if(!remote.exact(active).enabled||remote.exact(target).enabled||remote.sessions(target)!==0)throw fail('source_resume_unconfirmed');
                        r.pending.phase='resuming_unchanged';await save(r);
                        await provider.resumeUnchanged(active);
                        await provider.assertActive(active);
                        r.pending.phase='safe_refusal';await save(r);
                        throw fail('source_has_sessions');
                    }
                    // A local copy was verified before switching. Do not accept a stale snapshot.
                    if(remote.dataFingerprint(active)!==r.recovery.data||remote.accessFingerprint(active)!==r.recovery.access){
                        await provider.resumeUnchanged(active);
                        r.pending.phase='safe_refusal';await save(r);
                        throw fail('source_changed_since_backup');
                    }
                    const sourceAccess=remote.accessFingerprint(active);
                    if(remote.exact(target).enabled||remote.sessions(target)!==0)throw fail('target_not_isolated');
                    remote.unfence(target);
                    // Do not recreate historical users, company rights or tokens.
                    if(remote.accessFingerprint(target)!==sourceAccess){
                        remote.fence(target);
                        await provider.resumeUnchanged(active);
                        r.pending.phase='safe_refusal';await save(r);
                        throw fail('historical_access_reapproval_required');
                    }
                    if(target.state==='retired'&&remote.dataFingerprint(target)!==r.recovery.data){
                        remote.fence(target);
                        await provider.resumeUnchanged(active);
                        r.pending.phase='safe_refusal';await save(r);
                        throw fail('rollback_has_new_writes');
                    }
                    const backup=r.recovery;
                    await provider.assertStopped(active);
                    if(remote.sessions(target)!==0)throw fail('target_has_sessions');
                    remote.fence(active);
                    r.pending.phase='source_fenced';await save(r);
                    // Never auto-switch back after opening writes: a failed proof may hide new records.
                    const runtime=remote.provisionRuntime(target);
                    r.pending.phase='deploying';await save(r);
                    await provider.activate(target,runtime);
                    await provider.assertActive({...target,role:runtime.role});
                    active.state='retired';active.retentionHold=true;active.protectedSnapshot=backup.hash;active.revision=r.revision+1;
                    target.state='active';target.retentionHold=false;target.role=runtime.role;target.revision=r.revision+1;
                    r.activeDatabaseId=target.id;r.recovery=null;
                }else if(i.kind==='promote'){
                    await provider.assertActive(active);
                    if(remote.exact(target).enabled||remote.sessions(target)!==0)throw fail('retired_database_not_isolated');
                    r.primaryDatabaseId=active.id;target.retentionHold=false;target.revision=r.revision+1;
                }else if(i.kind==='delete'){
                    await provider.assertActive(active);
                    if(remote.exact(target).enabled||remote.sessions(target)!==0)throw fail('target_not_isolated');
                    r.pending.phase='deleting';await save(r);
                    remote.drop(target,active);
                    r.entries=r.entries.filter(e=>e.id!==target.id);
                }
                r.revision++;r.pending=null;r.lastStatus='complete';await save(r);
                return {status:'completed',catalog:publicCatalog(r)};
            }catch(e){
                if(r.pending?.phase==='safe_refusal'||r.pending?.phase==='reserved')r.pending=null;
                else r.pending={...r.pending,error:publicError(e)};
                // Fail closed. Both databases retained unless exact deletion finished; human reconciliation required.
                await save(r);
                throw fail(publicError(e));
            }
        });
    }
    return {execute,catalog:async()=>publicCatalog(await registry.read())};
}
