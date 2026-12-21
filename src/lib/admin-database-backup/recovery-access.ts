import type { BoundDatabaseProof, IndependentRecoveryProof } from './catalog-policy';

type Grant = { subject: string; company: string; role: 'OWNER'|'MEMBER'|'VIEWER' };
type Account = { subject: string; enabled: boolean; sessionVersion: number; credentialEpoch: number; administrator: boolean };
export type AccessSnapshot = { grants: readonly Grant[]; accounts: readonly Account[] };
const id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const roles = ['OWNER','MEMBER','VIEWER'] as const;
function map(snapshot: AccessSnapshot) {
    if (!snapshot || !Array.isArray(snapshot.accounts) || !Array.isArray(snapshot.grants)) return null;
    const accounts = new Map<string,Account>();
    const grants = new Map<string,Grant>();
    for (const a of snapshot.accounts) {
        if (!a || !id.test(a.subject) || accounts.has(a.subject) || typeof a.enabled!=='boolean' ||
            typeof a.administrator!=='boolean' || !Number.isSafeInteger(a.sessionVersion) || a.sessionVersion<0 ||
            !Number.isSafeInteger(a.credentialEpoch) || a.credentialEpoch<0) return null;
        accounts.set(a.subject,a);
    }
    for (const g of snapshot.grants) {
        if (!g || !accounts.has(g.subject) || !id.test(g.company) || !roles.includes(g.role)) return null;
        const key = g.subject + ':' + g.company;
        if (grants.has(key)) return null;
        grants.set(key,g);
    }
    return {accounts,grants};
}

type Decision = 'ready'|'unknown-current-access'|'stale-access'|'access-mismatch';
/** A candidate may never self-certify its permissions. Require equality to the complete
 * current authorization snapshot obtained out of band at the supplied epoch.
 * Lock/fence authorization writes before taking the current epoch and opening traffic.
 */
export function compareRecoveryAccess(
    candidate: AccessSnapshot,
    authority: {snapshot: AccessSnapshot; independentlyCollected: boolean; complete: boolean; epoch: number}|null,
    authoritativeEpoch: number,
): Decision {
    if (!authority || !authority.independentlyCollected || !authority.complete ||
        !Number.isSafeInteger(authoritativeEpoch) || authoritativeEpoch<0) return 'unknown-current-access';
    if (authority.epoch!==authoritativeEpoch) return 'stale-access';
    const a=map(authority.snapshot), b=map(candidate);
    if (!a || !b) return 'unknown-current-access';
    if (a.accounts.size!==b.accounts.size || a.grants.size!==b.grants.size) return 'access-mismatch';
    for (const [id,expected] of a.accounts) {
        const found=b.accounts.get(id);
        if (!found || found.enabled!==expected.enabled || found.administrator!==expected.administrator ||
            found.sessionVersion < expected.sessionVersion || found.credentialEpoch!==expected.credentialEpoch) return 'access-mismatch';
    }
    for (const [key,expected] of a.grants) if (b.grants.get(key)?.role!==expected.role) return 'access-mismatch';
    return 'ready';
}

/** Produces a trusted input only for the exact active database revision. The caller
 * supplies instance/backup/health observations from its protected operator channel.
 */
export function bindVerifiedRecovery(input: {
    active: {id:string;revision:number};
    observed: BoundDatabaseProof & {
        separateRestoreVerified:boolean;
        outsideDatabaseInstance:boolean;
        activeConnectionHealthy:boolean;
        authorizationEpoch:number;
    };
    candidate:AccessSnapshot;
    authority:Parameters<typeof compareRecoveryAccess>[1];
    currentAuthorizationEpoch:number;
    nowMs:number;
}): IndependentRecoveryProof|null {
    const {active,observed,nowMs}=input;
    if (observed.databaseId!==active.id || observed.databaseRevision!==active.revision ||
        observed.authorizationEpoch !== input.currentAuthorizationEpoch ||
        !Number.isSafeInteger(nowMs) || !Number.isSafeInteger(observed.checkedAtMs) ||
        observed.checkedAtMs>nowMs || nowMs-observed.checkedAtMs>30*60*1000 ||
        !observed.separateRestoreVerified || !observed.outsideDatabaseInstance || !observed.activeConnectionHealthy ||
        compareRecoveryAccess(input.candidate,input.authority,input.currentAuthorizationEpoch)!=='ready') return null;
    return {
        databaseId:observed.databaseId,databaseRevision:observed.databaseRevision,checkedAtMs:observed.checkedAtMs,
        separateRestoreVerified:true,outsideDatabaseInstance:true,activeConnectionHealthy:true,
    };
}
