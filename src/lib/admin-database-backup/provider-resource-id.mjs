// Provider identities are opaque signed values, never connection parameters.
// Preserve existing Render/local identifiers; allow the exact Neon identity
// emitted by neonPostgresResourceId without accepting arbitrary colon strings.
const legacy=/^[a-zA-Z0-9_/-]{1,128}$/;
const neon=/^neon:([a-z][a-z0-9-]{2,63}):(br-[a-z0-9-]{1,61}):(ep-[a-z0-9-]{1,61}):([1-9][0-9]{0,15})$/;
/** @param {unknown} value */
export function parseNeonRecoveryResource(value){
    if(typeof value!=='string'||value.length>128||value.trim()!==value)return null;
    const m=neon.exec(value);
    if(!m)return null;
    const databaseId=Number(m[4]);
    if(!Number.isSafeInteger(databaseId)||databaseId<1)return null;
    return {projectId:m[1],branchId:m[2],endpointId:m[3],databaseId};
}
/** @param {unknown} value */
export function isRecoveryProviderResource(value){
    return typeof value==='string'&&value.trim()===value&&(legacy.test(value)||parseNeonRecoveryResource(value)!==null);
}
/** @param {string} source @param {string} target */
export function distinctRecoveryProviderResources(source,target){
    if(!isRecoveryProviderResource(source)||!isRecoveryProviderResource(target)||source===target)return false;
    const s=parseNeonRecoveryResource(source),t=parseNeonRecoveryResource(target);
    // Neon copy-on-write branches/databases in one project are not our
    // independently provisioned physical recovery boundary.
    return !(s&&t&&s.projectId===t.projectId);
}
/** @param {string} resource @param {string} host */
export function recoveryResourceMatchesHost(resource,host){
    const n=parseNeonRecoveryResource(resource);
    if(!n)return isRecoveryProviderResource(resource); // external proof required for legacy identities
    return typeof host==='string'&&host.startsWith(n.endpointId+'.')&&/^(?:[a-z0-9-]+\.)?[a-z0-9-]+\.aws\.neon\.tech$/.test(host.slice(n.endpointId.length+1))&&host.trim()===host;
}
