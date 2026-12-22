import 'server-only';
import type { PrismaClient } from '@prisma/client';

/** Independent operator connection, never the app DATABASE_URL. The operator
 * must have a provisioned inherited membership ONLY in the dedicated runtime
 * role (Render's CREATEROLE-created membership alone cannot terminate it).
 * This primitive does not grant membership, mutate a shared login, or open
 * writes. The caller holds the durable switch claim and independently attests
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

export function createPostgresRuntimeFence(input:{
    control:Client; databaseId:string; runtimeRole:string; operatorRole:string;
    attest(databaseId:string):Promise<boolean>;
}){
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
