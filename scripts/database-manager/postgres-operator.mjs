// Runs exclusively on the owner's operator, never inside the web runtime.
import {spawn,spawnSync} from 'node:child_process';
import {createPublicKey,randomBytes} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {lstat,readFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createPgCommandFactory} from './pg-client-command.mjs';
import {assertOwnerPrivateFile} from './owner-private-storage.mjs';
import {stageVerifiedDatabaseBackup,DATABASE_BACKUP_ENVELOPE_HEADER_BYTES} from '../../src/lib/simple-database-backup/envelope-validator.mjs';

const fail=code=>Object.assign(Error(code),{code});
const ident=v=>{if(typeof v!=='string'||!/^([a-z][a-z0-9_]{0,62})$/.test(v))throw fail('unsafe_database_identifier');return '"'+v+'"';};
const lit=v=>"'"+String(v).replaceAll("'","''")+"'";
/** The server issues a signed ticket only to the explicitly configured owner (ID + admin email).
 * The local recheck must use the same identity and freshness, not the unrelated legacy global role. */
export function ownerIdentitySql(userId,email,sessionVersion){
    if(typeof userId!=='string'||!userId||userId.length>200||typeof email!=='string'||!email||email.length>320||
        !Number.isSafeInteger(sessionVersion)||sessionVersion<0||sessionVersion>2147483647)throw fail('owner_mismatch');
    return 'SELECT count(*) FROM "User" WHERE id='+lit(userId)+' AND email='+lit(email)+' AND "sessionVersion"='+String(sessionVersion)+' AND "passwordHash" IS NOT NULL';
}
const count=v=>{if(!/^\d+$/.test(v))throw fail('database_query_uncertain');return Number(v);};
const accessTables=['User','UserCompany','Company','GoogleIdentity','CompanyInvitation','PasswordReset','RegistrationChallenge'];
const cleanEnv=()=>({PATH:process.env.PATH,HOME:process.env.HOME,SystemRoot:process.env.SystemRoot,LANG:'C',LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH});
const finish=c=>new Promise((resolve,reject)=>{c.once('error',()=>reject(fail('restore_tool_failed')));c.once('close',(code,signal)=>code===0&&!signal?resolve():reject(fail('restore_tool_failed')));});
// The only cross-database capacity query is a fixed, read-only local control
// query. It returns aggregate metadata, never database names or business rows.
export const CAPACITY_SQL=`WITH db_sizes AS MATERIALIZED (
    SELECT pg_database_size(oid) AS bytes FROM pg_database WHERE NOT datistemplate
) SELECT json_build_object('database',current_database(),'user',current_user,
    'tls',(SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid()),
    'readOnly',current_setting('transaction_read_only')='on',
    'count',count(*),'observed',count(bytes),'totalBytes',coalesce(sum(bytes),0)::text)::text AS snapshot FROM db_sizes`;
const validCapacitySource=source=>source===null||!!source&&typeof source==='object'&&!Array.isArray(source)&&typeof source.name==='string'&&/^[a-z][a-z0-9_]{0,62}$/.test(source.name)&&typeof source.oid==='string'&&/^\d{1,10}$/.test(source.oid);
export function createPostgresOperator(c,{capacityCredentials}={}) {
    if(!isAbsolute(c.age??''))throw fail('local_tools_missing');
    const pgCommand=createPgCommandFactory(c);
    const local=c.localOnly===true, prefix=local?'mrnode_qa_':'mrnode_restore_';
    // An optional separate owner credential is only accepted by trusted local
    // code (not public config or a browser request). Same endpoint and CA,
    // fixed avnadmin/defaultdb, read-only SELECT only, never used by mutations.
    if(capacityCredentials!==undefined&&(local||!capacityCredentials||typeof capacityCredentials!=='object'||Array.isArray(capacityCredentials)||Object.keys(capacityCredentials).sort().join(',')!=='password,user'||capacityCredentials.user!=='avnadmin'||typeof capacityCredentials.password!=='string'||!capacityCredentials.password||capacityCredentials.password.length>4096||capacityCredentials.password.includes('\0')))throw fail('capacity_reader_invalid');
    const capacityReader=capacityCredentials?{user:capacityCredentials.user,password:capacityCredentials.password}:{user:c.adminUser,password:c.adminPassword};
    if(!Number.isInteger(c.port)||c.port<1||c.port>65535||typeof c.host!=='string'||!/^[\w.-]+$/.test(c.host))throw fail('invalid_endpoint');
    if(local?c.host!=='127.0.0.1':!c.host.endsWith('.aivencloud.com')||!isAbsolute(c.caFile??'')||!c.adminPassword)throw fail('strict_tls_required');
    ident(c.adminUser);
    if(c.controlDatabase!==(local?'postgres':'defaultdb'))throw fail('invalid_control_database');
    const name=v=>{ident(v);if(['postgres','defaultdb','template0','template1'].includes(v)||(local&&!v.startsWith(prefix)))throw fail('protected_database');return v;};
    const env=(database,user=c.adminUser,password=c.adminPassword??'')=>({...cleanEnv(),PGHOST:c.host,PGPORT:String(c.port),PGDATABASE:database,PGUSER:user,PGPASSWORD:password,PGSSLMODE:local?'disable':'verify-full',...(local?{}:{PGSSLROOTCERT:c.caFile}),PGCONNECT_TIMEOUT:'8',PGAPPNAME:'mrnode-owner-local',PGOPTIONS:'-c lock_timeout=5000 -c statement_timeout=60000'});
    const sql=(database,query,user,password,readOnly=false)=>{const e=env(database,user,password);if(readOnly)e.PGOPTIONS+=' -c default_transaction_read_only=on';const command=pgCommand('psql',['-X','-qAt','--no-password','-v','ON_ERROR_STOP=1'],e);const result=spawnSync(command.executable,command.args,{env:command.env,input:query,timeout:65000,maxBuffer:16*1024*1024,stdio:['pipe','pipe','ignore'],windowsHide:true});if(result.status!==0||result.error)throw fail('database_query_failed');return result.stdout.toString('utf8').trim();};
    const ctl=q=>sql(c.controlDatabase,q);
    function identity(n){
        name(n);const r=ctl('SELECT oid::text,datname,datallowconn::text FROM pg_database WHERE datname='+lit(n));if(!r)return null;
        const [oid,actual,enabled]=r.split('|');if(!/^\d+$/.test(oid)||actual!==n||!['true','false'].includes(enabled))throw fail('database_identity_uncertain');return {name:n,oid,enabled:enabled==='true'};
    }
    function exact(e){const a=identity(e.name);if(!a||a.oid!==e.oid)throw fail('physical_database_changed');return a;}
    function sessions(e){exact(e);return count(ctl("SELECT count(*) FROM pg_stat_activity WHERE datname="+lit(e.name)+" AND backend_type='client backend'"));}
    function fence(e){const a=exact(e);if(sessions(e)!==0)throw fail('database_has_sessions');if(a.enabled){ctl('ALTER DATABASE '+ident(e.name)+' ALLOW_CONNECTIONS false');}if(exact(e).enabled||sessions(e)!==0)throw fail('fence_uncertain');}
    function unfence(e){if(exact(e).enabled)throw fail('expected_fenced');ctl('ALTER DATABASE '+ident(e.name)+' ALLOW_CONNECTIONS true');if(!exact(e).enabled)throw fail('unfence_uncertain');}
    function manifest(e){
        if(!exact(e).enabled)throw fail('database_fenced');
        const tables=sql(e.name,"SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename COLLATE \"C\"").split(/\r?\n/).filter(Boolean);
        if(!tables.includes('_prisma_migrations')||!accessTables.every(t=>tables.includes(t)))throw fail('unexpected_schema');
        const migrations=sql(e.name,'SELECT migration_name || \':\' || checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"').split(/\r?\n/).filter(Boolean);
        if(!migrations.length||new Set(migrations).size!==migrations.length||sql(e.name,"SELECT (SELECT count(*) FROM pg_constraint WHERE NOT convalidated)+(SELECT count(*) FROM pg_index WHERE NOT indisvalid)")!=='0')throw fail('invalid_schema');
        const shape=sql(e.name,"SELECT encode(sha256(convert_to(COALESCE(string_agg(table_name||':'||column_name||':'||udt_name||':'||is_nullable,',' ORDER BY table_name COLLATE \"C\",ordinal_position),''),'UTF8')),'hex') FROM information_schema.columns WHERE table_schema='public'");
        if(!/^[a-f0-9]{64}$/.test(shape))throw fail('schema_proof_uncertain');
        return {tables,migrations,shape};
    }
    function accessFingerprint(e){
        exact(e);return accessTables.map(t=>{const digest=sql(e.name,"SELECT encode(sha256(convert_to(COALESCE(string_agg(encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),'' ORDER BY encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') COLLATE \"C\"),''),'UTF8')),'hex') FROM \""+t+"\" t");if(!/^[a-f0-9]{64}$/.test(digest))throw fail('access_proof_uncertain');return digest;}).join(':');
    }
    function dataFingerprint(e){
        // Exact snapshot evidence for the durable data and access graph; transient worker logs are excluded.
        const durable=['Declaration','DeclarationSummary','DeclarationHsCode','DeclarationComment','DeletedDeclaration','User','UserCompany','Company','GoogleIdentity','UserExcelPreference','UserArchiveCardPreference','CompanyAuditLog','DeclarationAliasLedger','HistoricalAliasPilotControl'];
        exact(e);return durable.map(t=>{const d=sql(e.name,"SELECT encode(sha256(convert_to(COALESCE(string_agg(encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),'' ORDER BY encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') COLLATE \"C\"),''),'UTF8')),'hex') FROM \""+t+"\" t");if(!/^[a-f0-9]{64}$/.test(d))throw fail('snapshot_uncertain');return d;}).join(':');
    }
    function assertCurrentOwner(source,userId,email,sessionVersion){
        if(!exact(source).enabled)throw fail('owner_mismatch');
        const result=sql(source.name,ownerIdentitySql(userId,email,sessionVersion),c.adminUser,c.adminPassword,true);
        if(result!=='1')throw fail('owner_mismatch');
    }
    function readCapacitySnapshot(){
        let raw;
        try{raw=sql('defaultdb',CAPACITY_SQL,capacityReader.user,capacityReader.password,true);}
        catch{throw fail('capacity_query_unavailable');}
        let snapshot;try{snapshot=JSON.parse(raw);}catch{throw fail('capacity_snapshot_unconfirmed');}
        const total=typeof snapshot?.totalBytes==='string'&&/^\d+$/.test(snapshot.totalBytes)?Number(snapshot.totalBytes):NaN;
        if(snapshot?.database!=='defaultdb'||snapshot.user!==capacityReader.user||snapshot.tls!==true||snapshot.readOnly!==true||!Number.isSafeInteger(snapshot.count)||snapshot.count<1||snapshot.observed!==snapshot.count||!Number.isSafeInteger(total)||total<=0)throw fail('capacity_snapshot_unconfirmed');
        return total;
    }
    function checkRestoreHeadroom(source, archiveBytes){
        if(local)return;
        if(!validCapacitySource(source))throw fail('restore_capacity_scope_required');
        const budget=c.storageBudgetBytes;
        if(!Number.isSafeInteger(budget)||budget<=0||budget>1_000_000_000||!Number.isSafeInteger(archiveBytes)||archiveBytes<=0)throw fail('storage_budget_unconfigured');
        const total=readCapacitySnapshot();
        const sourceBytes=source?count(sql('defaultdb',"SELECT pg_database_size("+lit(exact(source).name)+")::text",c.adminUser,c.adminPassword,true)):0;
        if(source&&(!Number.isSafeInteger(sourceBytes)||sourceBytes<=0||sourceBytes>total))throw fail('capacity_snapshot_unconfirmed');
        // Reserve an additional copy for transient WAL/index growth; conservative estimate, not a provider quota guarantee.
        const estimate=Math.max(sourceBytes,archiveBytes*(source?4:6));
        if(!Number.isSafeInteger(estimate)||!Number.isSafeInteger(total+2*estimate)||total+2*estimate>Math.floor(budget*.75))throw fail('insufficient_restore_headroom');
    }
    async function restore({archiveStream,signer,ageIdentityFile,expectedHash,expectedBytes,expectedManifest,capacitySource,prepared,allocated}){
        if(!local&&!validCapacitySource(capacitySource))throw fail('restore_capacity_scope_required');
        if(typeof prepared!=='function'||(!local&&typeof allocated!=='function')||!expectedManifest||!isAbsolute(ageIdentityFile))throw fail('registry_required');
        const key=signer?.type==='public'?signer:createPublicKey(signer);
        await assertOwnerPrivateFile(ageIdentityFile);
        const st=await lstat(ageIdentityFile);if(!st.isFile()||st.isSymbolicLink()||st.size>8192)throw fail('invalid_identity');
        const lines=(await readFile(ageIdentityFile,'ascii')).split(/\r?\n/).map(t=>t.trim()).filter(t=>t&&!t.startsWith('#'));
        if(lines.length!==1||!/^AGE-SECRET-KEY-1[023456789ACDEFGHJKLMNPQRSTUVWXYZ]{58}$/.test(lines[0]))throw fail('invalid_identity');
        const staged=await stageVerifiedDatabaseBackup(archiveStream,{trustedSigner:key});
        let target,restoreRole,roleCreated=false;
        try{
            if(staged.ciphertextSha256!==expectedHash||staged.bytes!==expectedBytes)throw fail('archive_identity_mismatch');
            // Staging/owner confirmation may take time. Re-read full capacity
            // before choosing an allocation or creating even a temporary role.
            if(!local)checkRestoreHeadroom(capacitySource,staged.bytes);
            const n=prefix+randomBytes(12).toString('hex');if(identity(n))throw fail('database_already_exists');
            restoreRole='mrnode_restore_owner_'+randomBytes(10).toString('hex');
            const restorePassword=randomBytes(32).toString('base64url');
            if(allocated)await allocated({name:n,ownerRole:restoreRole});
            // Use a separate no-admin login for pg_restore, not the provider administrator.
            ctl('CREATE ROLE '+ident(restoreRole)+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 1 PASSWORD '+lit(restorePassword)+' VALID UNTIL '+lit(new Date(Date.now()+15*60_000).toISOString()));
            roleCreated=true;
            ctl('GRANT '+ident(restoreRole)+' TO '+ident(c.adminUser));
            ctl('CREATE DATABASE '+ident(n)+' WITH OWNER '+ident(restoreRole)+' TEMPLATE template0');
            target=identity(n);if(!target)throw fail('create_uncertain');
            await prepared({...target,ownerRole:restoreRole});
            ctl('REVOKE CONNECT ON DATABASE '+ident(n)+' FROM PUBLIC');
            const roleProof=sql(n,"SELECT current_user||'|'||current_database()||'|'||rolsuper::text||'|'||rolcreaterole::text||'|'||rolcreatedb::text||'|'||rolreplication::text||'|'||rolbypassrls::text FROM pg_roles WHERE rolname=current_user",restoreRole,restorePassword);
            if(roleProof!==restoreRole+'|'+n+'|false|false|false|false|false')throw fail('restore_role_scope_uncertain');
            const signal=AbortSignal.timeout(600000);
            const command=pgCommand('pgRestore',['--single-transaction','--exit-on-error','--no-owner','--no-privileges','--no-password','--dbname',n],env(n,restoreRole,restorePassword));
            const a=spawn(c.age,['--decrypt','-i',ageIdentityFile],{env:cleanEnv(),stdio:['pipe','pipe','ignore'],windowsHide:true,signal});
            const p=spawn(command.executable,command.args,{env:command.env,stdio:['pipe','ignore','ignore'],windowsHide:true,signal});
            try{await Promise.all([finish(a),finish(p),pipeline(createReadStream(staged.path,{start:DATABASE_BACKUP_ENVELOPE_HEADER_BYTES}),a.stdin,{signal}),pipeline(a.stdout,p.stdin,{signal})]);}catch(err){a.kill();p.kill();throw err;}
            ctl('ALTER ROLE '+ident(restoreRole)+' NOLOGIN PASSWORD NULL');
            if(ctl('SELECT rolcanlogin::text FROM pg_roles WHERE rolname='+lit(restoreRole))!=='false')throw fail('restore_role_seal_uncertain');
            const actual=manifest(target);
            if(JSON.stringify(actual)!==JSON.stringify(expectedManifest))throw fail('restore_schema_mismatch');
            const proof={target:{...target,ownerRole:restoreRole},manifest:actual,access:accessFingerprint(target),data:dataFingerprint(target)};
            fence(target);
            return proof;
        }catch(err){if(roleCreated)try{ctl('ALTER ROLE '+ident(restoreRole)+' NOLOGIN PASSWORD NULL');}catch{}if(target)try{fence(target);}catch{}throw err;}finally{await staged.release();}
    }
    function drop(e,active){
        exact(e);if(active)exact(active);
        if((active&&(e.name===active.name||e.oid===active.oid))||!(e.name.startsWith(prefix)||(e.name===c.initialDatabaseName&&e.oid===c.initialDatabaseOid))||exact(e).enabled||sessions(e)!==0)throw fail('protected_database');
        ctl('DROP DATABASE '+ident(e.name));if(identity(e.name))throw fail('delete_uncertain');
    }
    function quarantineEmergency(e){
        if(exact(e).enabled||sessions(e)!==0)throw fail('emergency_not_isolated');
        unfence(e);
        try{
            sql(e.name,`BEGIN;
                UPDATE "User" SET "passwordHash"=NULL,"role"='BROKER',"activeCompanyId"=NULL,"companyId"=NULL,
                    "sessionVersion"=CASE WHEN "sessionVersion"<2147483647 THEN "sessionVersion"+1 ELSE "sessionVersion" END;
                UPDATE "UserCompany" SET "isActive"=false;
                UPDATE "Company" SET "customsToken"=NULL,"isActive"=false;
                DELETE FROM "GoogleIdentity"; DELETE FROM "PasswordReset"; DELETE FROM "RegistrationChallenge";
                UPDATE "CompanyInvitation" SET status=CASE WHEN status='PENDING' THEN 'EXPIRED' ELSE status END,"emailCodeHash"=NULL;
                UPDATE "SyncJob" SET status='cancelled' WHERE status='processing';
                UPDATE "DeclarationRestoreJob" SET status='cancelled',"leaseId"=NULL,"leaseUntil"=NULL WHERE status IN ('queued','processing','running');
                DELETE FROM "OperationLock";
                COMMIT;`);
            const unsafe=sql(e.name,`SELECT (SELECT count(*) FROM "User" WHERE "passwordHash" IS NOT NULL OR role='ADMIN' OR "activeCompanyId" IS NOT NULL OR "companyId" IS NOT NULL)
                +(SELECT count(*) FROM "UserCompany" WHERE "isActive")
                +(SELECT count(*) FROM "Company" WHERE "isActive" OR "customsToken" IS NOT NULL)
                +(SELECT count(*) FROM "GoogleIdentity")+(SELECT count(*) FROM "PasswordReset")+(SELECT count(*) FROM "RegistrationChallenge")
                +(SELECT count(*) FROM "CompanyInvitation" WHERE status='PENDING')`);
            if(unsafe!=='0')throw fail('emergency_access_not_blocked');
        }finally{fence(e);}
        return {blocked:true};
    }
    function provisionRuntime(e){
        if(!exact(e).enabled)throw fail('database_fenced');
        const role='mrnode_runtime_'+randomBytes(10).toString('hex'),password=randomBytes(32).toString('base64url');
        ctl('CREATE ROLE '+ident(role)+' LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 4 PASSWORD '+lit(password));
        ctl('GRANT CONNECT ON DATABASE '+ident(e.name)+' TO '+ident(role));
        sql(e.name,'GRANT USAGE ON SCHEMA public TO '+ident(role)+'; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO '+ident(role)+'; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO '+ident(role)+'; REVOKE INSERT, UPDATE, DELETE ON TABLE public._prisma_migrations FROM '+ident(role)+';');
        const observed=sql(e.name,"SELECT current_database()||'|'||current_user||'|'||has_schema_privilege(current_user,'public','CREATE')::text",role,password);
        if(observed!==e.name+'|'+role+'|false')throw fail('runtime_scope_uncertain');
        return {role,password};
    }
    return {localOnly:local,assertCurrentOwner,checkRestoreHeadroom,identity,exact,sessions,fence,unfence,manifest,accessFingerprint,dataFingerprint,restore,drop,provisionRuntime,quarantineEmergency};
}
