import 'server-only';
import {createHash} from 'node:crypto';

/** Independent server operator only. API scope belongs to one separately
 * provisioned workspace/service. No token, URL, or provider selector comes
 * from a browser request. The client never opens database writes. */
type Artifact =
    | { kind: 'git'; repository: string; commitId: string }
    | { kind: 'image'; imageRepository: string; digest: string };
type Service = {
    id: string; ownerId: string; environmentId: string; artifact: Artifact;
};
type Binding = {
    databaseId: string; databaseUrl: string;
    host: string; port: number; database: string; runtimeRole: string;
};
type Fetch = typeof fetch;
type Json = Record<string, unknown>;
const origin = 'https://api.render.com/v1';
const idPattern = /^[a-z][a-z0-9-]{2,127}$/;
const commitPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const pending = new Set(['created','queued','build_in_progress','update_in_progress','pre_deploy_in_progress']);
const failed = new Set(['build_failed','update_failed','pre_deploy_failed','canceled']);
const knownStatus = (status:string)=>pending.has(status) || failed.has(status) || status==='live' || status==='deactivated';
const unavailable = () => new Error('Render switch needs reconciliation');
function object(value: unknown): Json {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable();
    return value as Json;
}
function requireValue(condition: unknown): asserts condition { if (!condition) throw unavailable(); }
function validBinding(binding: Binding) {
    try {
        const url = new URL(binding.databaseUrl);
        return !!binding.databaseId && !!binding.host && Number.isSafeInteger(binding.port) && binding.port>=1 && binding.port<=65535 &&
            ['postgres:','postgresql:'].includes(url.protocol) &&
            url.hostname === binding.host && Number(url.port || 5432) === binding.port &&
            decodeURIComponent(url.pathname.slice(1)) === binding.database &&
            decodeURIComponent(url.username) === binding.runtimeRole && !!url.password &&
            !url.hash && !!binding.runtimeRole && !!binding.database &&
            [...url.searchParams.keys()].every(k=>['sslmode','sslaccept','schema','connection_limit','connect_timeout','pool_timeout','sslcert'].includes(k) && url.searchParams.getAll(k).length===1) &&
            !url.searchParams.has('host') && !url.searchParams.has('hostaddr') &&
            !url.searchParams.has('user') && !url.searchParams.has('port') &&
            !url.searchParams.has('dbname') && !url.searchParams.has('password') &&
            !url.searchParams.has('options') && url.searchParams.getAll('sslmode').length === 1 &&
            url.searchParams.get('sslmode') === 'require' &&
            url.searchParams.get('sslaccept') === 'strict';
    } catch { return false; }
}
function artifactMatches(value: Json, artifact: Artifact) {
    if (artifact.kind === 'git') return object(value.commit).id === artifact.commitId;
    const sha=object(value.image).sha;
    return sha===artifact.digest || (typeof sha==='string' && 'sha256:'+sha===artifact.digest);
}
function exactDeploy(value: unknown, artifact: Artifact) {
    const deploy = object(value);
    const id = deploy.id;
    requireValue(typeof id === 'string' && /^dep-[a-z0-9]+$/.test(id) && artifactMatches(deploy, artifact));
    requireValue(typeof deploy.status === 'string' &&
        knownStatus(deploy.status));
    return { id, status: deploy.status };
}

export function createRenderSwitchClient(input: {
    service: Service; token: string; bindings: readonly Binding[];
    /** Trusted, independent pointer and database proof. Never sourced from an
     * app health response or a request boolean. The operator holds the claim. */
    bothWritesFenced(sourceId: string, targetId: string): Promise<boolean>;
    fetchImpl?: Fetch;
}) {
    const {service,token}=input;
    requireValue(/^srv-[a-z0-9]+$/.test(service.id) && idPattern.test(service.ownerId) &&
        idPattern.test(service.environmentId) && token.length > 16 && !/\s/.test(token));
    const artifact = Object.freeze({...service.artifact});
    if (artifact.kind === 'git') requireValue(commitPattern.test(artifact.commitId) &&
        /^https:\/\/github\.com\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(artifact.repository));
    else requireValue(digestPattern.test(artifact.digest) && /^[a-z0-9.-]+\/[a-z0-9_./-]+$/.test(artifact.imageRepository));
    const config = Object.freeze({...service,artifact});
    const bindings = new Map<string, Readonly<Binding>>();
    for (const item of input.bindings) {
        requireValue(validBinding(item) && !bindings.has(item.databaseId) &&
            !Array.from(bindings.values()).some(b => b.databaseUrl === item.databaseUrl ||
                (b.host === item.host && b.port === item.port && (b.database === item.database || b.runtimeRole === item.runtimeRole))));
        bindings.set(item.databaseId,Object.freeze({...item}));
    }
    const base = '/services/' + config.id;
    const envPath = base + '/env-vars/DATABASE_URL';
    const bootstrapPath=base+'/env-vars/MRNODE_RECOVERY_BOOTSTRAP_TOKEN';
    const authPath=base+'/env-vars/AUTH_SECRET';
    const authFingerprint=(secret:string)=>createHash('sha256').update(secret,'utf8').digest('hex');
    const call = input.fetchImpl ?? fetch;
    async function request(method: 'GET'|'PUT'|'POST', path: string, body?: Json, expected = 200): Promise<unknown> {
        try {
            const response = await call(origin + path, {
                method, redirect:'error', cache:'no-store',
                headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body ? {'Content-Type':'application/json'} : {})},
                ...(body ? {body:JSON.stringify(body)} : {}), signal:AbortSignal.timeout(15_000),
            });
            requireValue(response.status===expected);
            // PUT may return an environment variable containing a secret; discard it.
            if (method==='PUT') { await response.body?.cancel(); return null; }
            return await response.json();
        } catch { throw unavailable(); }
    }
    async function assertService() {
        const s=object(await request('GET',base));
        requireValue(s.id===config.id && s.ownerId===config.ownerId &&
            s.environmentId===config.environmentId && s.type==='web_service' && s.suspended==='not_suspended');
        if (artifact.kind==='git') {
            // Git-backed services genuinely auto-deploy; never relax this guard.
            requireValue(s.repo===artifact.repository && (s.autoDeploy==='no' || s.autoDeploy===false) &&
                (s.autoDeployTrigger===undefined || s.autoDeployTrigger==='off'));
        } else {
            // Render's image-backed services do not support Git auto-deploys,
            // although the live API reports the default yes/commit fields.
            // Only permit this documented case for a verified image-only
            // service, without any Git repository or build source.
            requireValue((s.repo===undefined || s.repo===null || s.repo==='') &&
                (s.buildSourceId===undefined || s.buildSourceId===null || s.buildSourceId==='') &&
                (s.autoDeploy==='yes' || s.autoDeploy==='no' || s.autoDeploy===true || s.autoDeploy===false) &&
                (s.autoDeployTrigger===undefined || s.autoDeployTrigger==='off' || s.autoDeployTrigger==='commit') &&
                typeof s.imagePath==='string' &&
                (s.imagePath===artifact.imageRepository || s.imagePath.startsWith(artifact.imageRepository+':') ||
                    s.imagePath.startsWith(artifact.imageRepository+'@')));
        }
        return s;
    }
    function binding(id: string) { const b=bindings.get(id); requireValue(b); return b; }
    async function assertEnvironment(expectedId: string) {
        // Retrieve exactly the service-local variable, not the entire env or group.
        const result=object(await request('GET',envPath));
        requireValue(result.key==='DATABASE_URL' && result.value===binding(expectedId).databaseUrl);
    }
    async function assertAuthFingerprint(expected:string){
        requireValue(/^[a-f0-9]{64}$/.test(expected));
        const value=object(await request('GET',authPath));
        requireValue(value.key==='AUTH_SECRET'&&typeof value.value==='string'&&authFingerprint(value.value)===expected);
    }
    async function assertFences(sourceId: string,targetId: string) {
        requireValue(sourceId!==targetId && binding(sourceId) && binding(targetId) &&
            await input.bothWritesFenced(sourceId,targetId)===true);
    }
    async function assertNoCompetingDeploy(expectedLiveId?:string) {
        const query=new URLSearchParams({limit:'20'});
        for(const status of [...pending,'live']) query.append('status',status);
        const entries = await request('GET',base+'/deploys?'+query.toString());
        // Filter all live/in-progress deploys, without assuming result order.
        // A full page is ambiguous; refuse rather than miss a competitor.
        requireValue(Array.isArray(entries) && entries.length<20);
        const ds=entries.map(e=>object(object(e).deploy));
        requireValue(ds.every(d=>typeof d.id==='string' && typeof d.status==='string' &&
            (pending.has(d.status) || d.status==='live')));
        requireValue(!ds.some(d=>pending.has(d.status as string)));
        const live=ds.filter(d=>d.status==='live');
        if (expectedLiveId!==undefined) requireValue(live.length===1 && live[0].id===expectedLiveId);
        else requireValue(live.length<=1);
    }
    return {
        /** Alias support is opt-in and only for the specifically observed Free
         * service format. Missing/unknown plan is not a Free assertion. */
        async isFreeService(){
            const s=await assertService();
            const details=s.serviceDetails;
            return !!details&&typeof details==='object'&&!Array.isArray(details)&&(details as Json).plan==='free';
        },
        /** Call exactly once for a durable activation claim. Unknown PUT/POST
         * effect is deliberately not retried by this method. A new claim must
         * not be manufactured from a failed response. */
        async activate(input: {sourceId:string;targetId:string;bootstrap?:{previous:string;next:string};authRotation?:{previousFingerprint:string;nextSecret:string;nextFingerprint:string}}):Promise<{deploymentId:string}> {
            const {sourceId,targetId}=input;
            await assertFences(sourceId,targetId);
            await assertService();
            await assertNoCompetingDeploy();
            await assertEnvironment(sourceId);
            if(input.authRotation){
                const {previousFingerprint,nextSecret,nextFingerprint}=input.authRotation;
                requireValue(/^[a-f0-9]{64}$/.test(previousFingerprint)&&/^[a-f0-9]{64}$/.test(nextFingerprint)&&previousFingerprint!==nextFingerprint&&
                    /^[A-Za-z0-9_-]{43,128}$/.test(nextSecret)&&authFingerprint(nextSecret)===nextFingerprint);
                // Exact previous version guard before any provider mutation.
                await assertAuthFingerprint(previousFingerprint);
                if(input.bootstrap){
                    requireValue(/^[a-f0-9]{64}$/.test(input.bootstrap.previous)&&/^[a-f0-9]{64}$/.test(input.bootstrap.next)&&input.bootstrap.previous!==input.bootstrap.next);
                    const oldBootstrap=object(await request('GET',bootstrapPath));
                    requireValue(oldBootstrap.key==='MRNODE_RECOVERY_BOOTSTRAP_TOKEN'&&oldBootstrap.value===input.bootstrap.previous);
                }
                await assertFences(sourceId,targetId);
                await request('PUT',authPath,{value:nextSecret});
                await assertAuthFingerprint(nextFingerprint);
                await assertService();await assertNoCompetingDeploy();await assertEnvironment(sourceId);
            }
            if(input.bootstrap){
                // Optional only on explicitly provisioned recovery runtime.
                // Update just this one additional exact variable. Never
                // substitute whole service env or send token to browser.
                const {previous,next}=input.bootstrap;
                requireValue(/^[a-f0-9]{64}$/.test(previous)&&/^[a-f0-9]{64}$/.test(next)&&previous!==next);
                const old=object(await request('GET',bootstrapPath));
                requireValue(old.key==='MRNODE_RECOVERY_BOOTSTRAP_TOKEN'&&old.value===previous);
                await assertFences(sourceId,targetId);
                await request('PUT',bootstrapPath,{value:next});
                const current=object(await request('GET',bootstrapPath));
                requireValue(current.key==='MRNODE_RECOVERY_BOOTSTRAP_TOKEN'&&current.value===next);
                await assertService();await assertNoCompetingDeploy();await assertEnvironment(sourceId);
            }
            await assertFences(sourceId,targetId);
            await request('PUT',envPath,{value:binding(targetId).databaseUrl});
            await assertEnvironment(targetId);
            if(input.authRotation)await assertAuthFingerprint(input.authRotation.nextFingerprint);
            await assertService();
            await assertNoCompetingDeploy();
            await assertFences(sourceId,targetId);
            const body=artifact.kind==='git' ? {commitId:artifact.commitId} :
                {imageUrl:artifact.imageRepository+'@'+artifact.digest};
            const d=exactDeploy(await request('POST',base+'/deploys',body,201),artifact);
            requireValue(d.status==='live' || pending.has(d.status));
            return {deploymentId:d.id};
        },
        /** Only the trusted operator, only this exact service-local variable.
         * Caller verifies its digest against previously registered state. */
        async readBootstrapToken(){
            await assertService();
            const r=object(await request('GET',bootstrapPath));
            requireValue(r.key==='MRNODE_RECOVERY_BOOTSTRAP_TOKEN'&&typeof r.value==='string'&&/^[a-f0-9]{64}$/.test(r.value));
            return r.value;
        },
        /** Exact documented Render instance data; no deploy attribution from
         * this endpoint alone. A fresh bootstrap token and prior-instance
         * exclusion are separately required. */
        async listServiceInstances(){
            await assertService();
            const rows=await request('GET',base+'/instances');
            requireValue(Array.isArray(rows)&&rows.length<=20);
            const parsed=rows.map(value=>{
                const r=object(value),created=typeof r.createdAt==='string'?Date.parse(r.createdAt):NaN;
                requireValue(typeof r.id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(r.id)&&Number.isFinite(created)&&
                    typeof r.status==='string'&&['PENDING','RUNNING','SUCCEEDED','FAILED','UNKNOWN'].includes(r.status)&&typeof r.ready==='boolean');
                return {id:r.id,createdAtMs:created,ready:r.status==='RUNNING'&&r.ready};
            });
            requireValue(new Set(parsed.map(r=>r.id)).size===parsed.length);
            return parsed;
        },
        /** Provider status is NOT proof that the application has opened the
         * correct database. Independently attest runtime identity, stop workers,
         * hold guards, and recheck before opening writes. */
        async verifyProviderDeployment(input:{sourceId:string;targetId:string;deploymentId:string;authSecretFingerprint?:string}):Promise<'pending'|'live'|'failed'> {
            const {sourceId,targetId,deploymentId}=input;
            requireValue(/^dep-[a-z0-9]+$/.test(deploymentId));
            await assertFences(sourceId,targetId);
            await assertService();
            await assertEnvironment(targetId);
            if(input.authSecretFingerprint!==undefined)await assertAuthFingerprint(input.authSecretFingerprint);
            const d=exactDeploy(await request('GET',base+'/deploys/'+deploymentId),artifact);
            requireValue(d.id===deploymentId);
            if (pending.has(d.status)) return 'pending';
            if (failed.has(d.status)) { await assertNoCompetingDeploy(); return 'failed'; }
            requireValue(d.status==='live');
            await assertNoCompetingDeploy(deploymentId);
            await assertFences(sourceId,targetId);
            return 'live';
        },
    };
}
