import 'server-only';
import type { PrismaClient } from '@prisma/client';

/** Independent operator connection, never the app DATABASE_URL. The operator
 * must have a provisioned inherited membership ONLY in the dedicated runtime
 * role (Render's CREATEROLE-created membership alone cannot terminate it).
 * These primitives do not grant membership or mutate a shared login. The
 * opening path is separate from the closing adapter. The caller holds the durable switch claim and independently attests
 * the direct provider identity; a database-internal marker is insufficient. */
type Client = Pick<PrismaClient,'$queryRaw'|'$executeRawUnsafe'>;
type RoleObservation = {
    actor: string; roleName: string; canLogin: boolean; privileged: boolean;
    operatorCanInherit: boolean; operatorCanManage: boolean; operatorSuperuser: boolean;
    roleInheritsOtherRoles: boolean; otherMembers: boolean; ownsDatabase: boolean;
    sessions: number; prepared: number;
};
function unavailable(){return new Error('Runtime fence unavailable; reconcile before switching');}
function requireValue(condition:unknown):asserts condition{if(!condition)throw unavailable();}
const identifier = /^[a-z][a-z0-9_]{2,62}$/;

type RoleInput = {
    control:Client; databaseId:string; runtimeRole:string; operatorRole:string;
    attest(databaseId:string):Promise<boolean>;
};

function createRoleGuard(input:RoleInput){
    const {control,databaseId,runtimeRole,operatorRole}=input;
    requireValue(!!databaseId && identifier.test(runtimeRole) && identifier.test(operatorRole) && runtimeRole!==operatorRole);
    async function attest(){
        requireValue(await input.attest(databaseId)===true);
    }
    async function observe():Promise<RoleObservation>{
        await attest();
        const [row]=await control.$queryRaw<RoleObservation[]>`
          SELECT current_user::text AS actor,r.rolname::text AS "roleName",r.rolcanlogin AS "canLogin",
            (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls) AS privileged,
            pg_has_role(current_user,r.oid,'USAGE') AS "operatorCanInherit",
            actor.rolcreaterole AS "operatorCanManage",actor.rolsuper AS "operatorSuperuser",
            EXISTS(SELECT 1 FROM pg_auth_members a WHERE a.member=r.oid) AS "roleInheritsOtherRoles",
            EXISTS(SELECT 1 FROM pg_auth_members a WHERE a.roleid=r.oid AND a.member<>actor.oid) AS "otherMembers",
            EXISTS(SELECT 1 FROM pg_database d WHERE d.datdba=r.oid) AS "ownsDatabase",
            (SELECT count(*)::int FROM pg_stat_activity a WHERE a.usesysid=r.oid) AS sessions,
            (SELECT count(*)::int FROM pg_prepared_xacts p WHERE p.owner=r.rolname) AS prepared
          FROM pg_roles r JOIN pg_roles actor ON actor.rolname=current_user
          WHERE r.rolname=${runtimeRole}
        `;
        requireValue(row && row.actor===operatorRole && row.roleName===runtimeRole &&
            row.privileged===false && row.operatorCanInherit===true &&
            row.operatorCanManage===true && row.operatorSuperuser===false &&
            row.roleInheritsOtherRoles===false && row.otherMembers===false &&
            row.ownsDatabase===false && Number.isSafeInteger(row.sessions) && row.sessions>=0 &&
            Number.isSafeInteger(row.prepared) && row.prepared>=0);
        return row;
    }
    function closed(row:RoleObservation){return row.canLogin===false && row.sessions===0 && row.prepared===0;}
    return {
        async isClosed():Promise<boolean>{
            try{return closed(await observe());}catch{return false;}
        },
        async isOpenBeforeLaunch():Promise<boolean>{
            try{
                const row=await observe();
                return row.canLogin===true && row.sessions===0 && row.prepared===0;
            }catch{return false;}
        },
        async openAfterAuthorization(authorize:()=>Promise<boolean>,beforeEnableLogin?:()=>Promise<void>,signal?:AbortSignal):Promise<void>{
            try{
                requireValue(!signal?.aborted&&closed(await observe()));
                requireValue(!signal?.aborted&&await authorize()===true);
                requireValue(closed(await observe()));
                if(beforeEnableLogin){requireValue(!signal?.aborted);await beforeEnableLogin();requireValue(!signal?.aborted&&closed(await observe()));}
                requireValue(!signal?.aborted);
                // Never accept arbitrary roles or SQL. Caller owns the durable
                // exclusive OPEN claim, has reserved one runtime launch and
                // guarantees no concurrent provider or role mutation.
                await control.$executeRawUnsafe('ALTER ROLE "'+runtimeRole+'" LOGIN');
                const opened=await observe();
                requireValue(!signal?.aborted&&opened.canLogin===true && opened.sessions===0 && opened.prepared===0);
            }catch{throw unavailable();}
        },
        async close():Promise<void>{
            try{
                const initial=await observe();
                requireValue(initial.prepared===0 && initial.sessions<=20);
                await attest();
                // Identifier is validated once and is not supplied by an HTTP request.
                // NOLOGIN commits before terminating old sessions.
                await control.$executeRawUnsafe('ALTER ROLE "'+runtimeRole+'" NOLOGIN');
                const guarded=await observe();
                requireValue(guarded.canLogin===false && guarded.prepared===0 && guarded.sessions<=20);
                // Only exact role sessions on this independently attested direct
                // cluster. Never signal the operator, all users, or a PID from
                // request input. No retry if a provider result is ambiguous.
                if(guarded.sessions>0){
                    await attest();
                    const results=await control.$queryRaw<Array<{terminated:boolean}>>`
                        SELECT pg_terminate_backend(a.pid,5000) AS terminated
                        FROM pg_stat_activity a JOIN pg_roles r ON r.oid=a.usesysid
                        WHERE r.rolname=${runtimeRole} AND a.pid<>pg_backend_pid()
                    `;
                    requireValue(results.length<=20 && results.every(r=>r.terminated===true));
                }
                requireValue(closed(await observe()));
            }catch{throw unavailable();}
        },
    };
}

/** Existing closed-write adapter deliberately exposes no opening operation. */
export function createPostgresRuntimeFence(input:RoleInput) {
    const guard=createRoleGuard(input);
    return { isClosed:guard.isClosed,close:guard.close };
}

/** Separate trusted OPEN-step primitive. Not an application or public route.
 * Authorization must re-observe the other fenced role, exclusive provider
 * authority and the durable reservation immediately before opening. In-memory
 * one-shot plus durable operator reservation; uncertain effects never retry. */
export function createPostgresRuntimeOpening(input:RoleInput & {authorizeOpening():Promise<boolean>;signal?:AbortSignal}) {
    const guard=createRoleGuard(input);
    let attempted=false;
    return {
        isOpenBeforeLaunch:guard.isOpenBeforeLaunch,
        async openOnce() {
            if(attempted)throw unavailable();
            attempted=true;
            await guard.openAfterAuthorization(input.authorizeOpening,undefined,input.signal);
        },
    };
}

/** Emergency quarantine revokes CONNECT as well as LOGIN. Only the exact
 * independently authorized, non-superuser DB owner may restore CONNECT for
 * the dedicated target runtime role after the durable release claim. The
 * restore role and PUBLIC stay closed. A partial effect cannot auto-retry. */
export function createEmergencyPostgresRuntimeOpening(input:RoleInput&{
    databaseName:string;restoreRole:string;authorizeOpening():Promise<boolean>;signal?:AbortSignal;
}){
    const {databaseName,restoreRole,runtimeRole,operatorRole,control}=input;
    requireValue(/^mrnode_restore_[a-f0-9]{16}$/.test(databaseName)&&restoreRole==='mrnode_restore_role_'+databaseName.slice('mrnode_restore_'.length)&&
        identifier.test(restoreRole)&&new Set([restoreRole,runtimeRole,operatorRole]).size===3);
    const guard=createRoleGuard(input);let attempted=false;
    async function network(expectedRuntimeConnect:boolean){
        requireValue(await input.attest(input.databaseId)===true);
        const [r]=await control.$queryRaw<Array<{database:string;actor:string;owner:string;public_connect:boolean;runtime_connect:boolean;restore_connect:boolean;restore_closed:boolean;restore_ordinary:boolean;sessions:number;prepared:number}>>`
            SELECT current_database() AS database,current_user AS actor,pg_get_userbyid(d.datdba) AS owner,
                EXISTS(SELECT 1 FROM aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a WHERE a.grantee=0 AND a.privilege_type='CONNECT') AS public_connect,
                has_database_privilege(${runtimeRole},current_database(),'CONNECT') AS runtime_connect,has_database_privilege(${restoreRole},current_database(),'CONNECT') AS restore_connect,
                NOT r.rolcanlogin AS restore_closed,NOT(r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls) AS restore_ordinary,
                (SELECT count(*)::int FROM pg_stat_activity WHERE usename=${restoreRole}) AS sessions,
                (SELECT count(*)::int FROM pg_prepared_xacts WHERE owner=${restoreRole}) AS prepared
            FROM pg_database d JOIN pg_roles r ON r.rolname=${restoreRole} WHERE d.datname=current_database()`;
        return !!r&&r.database===databaseName&&r.actor===operatorRole&&r.owner===operatorRole&&!r.public_connect&&r.runtime_connect===expectedRuntimeConnect&&
            !r.restore_connect&&r.restore_closed&&r.restore_ordinary&&r.sessions===0&&r.prepared===0;
    }
    return {
        async isOpenBeforeLaunch(){try{return await guard.isOpenBeforeLaunch()&&await network(true);}catch{return false;}},
        async openOnce(){
            if(attempted)throw unavailable();attempted=true;
            try{
                requireValue(!input.signal?.aborted&&await network(false)&&await guard.isClosed()&&!input.signal?.aborted);
                await guard.openAfterAuthorization(async()=>!input.signal?.aborted&&await network(false)&&await input.authorizeOpening()===true,async()=>{
                    requireValue(!input.signal?.aborted&&await network(false)&&!input.signal?.aborted);
                    await control.$executeRawUnsafe('GRANT CONNECT ON DATABASE "'+databaseName+'" TO "'+runtimeRole+'"');
                    requireValue(!input.signal?.aborted&&await network(true));
                },input.signal);
                requireValue(!input.signal?.aborted&&await network(true)&&await guard.isOpenBeforeLaunch()&&!input.signal?.aborted);
            }catch{throw unavailable();}
        },
    };
}
