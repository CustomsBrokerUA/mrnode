import { describe,expect,it,vi } from 'vitest';
import {createHash} from 'node:crypto';
vi.mock('server-only',()=>({}));
import { createRenderSwitchClient } from './render-switch-client';
const id='srv-test123', ownerId='tea-qa123', environmentId='evm-qa123';
const repo='https://github.com/example/synthetic';
const commitId='1'.repeat(40);
const source={databaseId:'old',databaseUrl:'postgresql://old_role:fakeA@old.invalid:5432/source?sslmode=require&sslaccept=strict',host:'old.invalid',port:5432,database:'source',runtimeRole:'old_role'};
const target={databaseId:'new',databaseUrl:'postgresql://new_role:fakeB@new.invalid:5432/target?sslmode=require&sslaccept=strict',host:'new.invalid',port:5432,database:'target',runtimeRole:'new_role'};
const service={id,ownerId,environmentId,type:'web_service',suspended:'not_suspended',autoDeploy:'no',autoDeployTrigger:'off',repo};
const artifact={kind:'git' as const,repository:repo,commitId};
const deployed={id:'dep-result1',status:'created',commit:{id:commitId}};
function fixture(config: {service?:Record<string,unknown>; startUrl?:string; lose?:'PUT'|'POST'; competitor?:boolean; fence?:()=>boolean; deploy?:Record<string,unknown>; deployList?:unknown[];instances?:unknown[];bootstrap?:string}={}) {
    let db=config.startUrl??source.databaseUrl;
    let bootstrap=config.bootstrap??'a'.repeat(64);
    let live=false;
    let authSecret='A'.repeat(43);
    const requests:Array<{method:string;path:string;body:unknown;redirect:unknown}>=[];
    const fetchImpl=vi.fn(async (url:URL|RequestInfo,init?:RequestInit)=>{
        const u=new URL(String(url)); const method=init?.method??'GET';
        const path=u.pathname+u.search;
        requests.push({method,path,body:init?.body ? JSON.parse(init.body as string):undefined,redirect:init?.redirect});
        if(u.origin!=='https://api.render.com') throw Error('unexpected origin');
        const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
        if(path==='/v1/services/'+id) return json({...service,...config.service});
        if(path.endsWith('/env-vars/AUTH_SECRET')){
            if(method==='GET')return json({key:'AUTH_SECRET',value:authSecret});
            authSecret=JSON.parse(init!.body as string).value;return json({key:'AUTH_SECRET',value:authSecret});
        }
        if(path.endsWith('/env-vars/MRNODE_RECOVERY_BOOTSTRAP_TOKEN')){
            if(method==='GET')return json({key:'MRNODE_RECOVERY_BOOTSTRAP_TOKEN',value:bootstrap});
            bootstrap=JSON.parse(init!.body as string).value;
            return json({key:'MRNODE_RECOVERY_BOOTSTRAP_TOKEN',value:bootstrap});
        }
        if(path.endsWith('/instances'))return json(config.instances??[{id:'instance-old',createdAt:'2026-12-22T12:00:00Z',ready:true,status:'RUNNING'}]);
        if(path.endsWith('/env-vars/DATABASE_URL')) {
            if(method==='GET')return json({key:'DATABASE_URL',value:db});
            db=JSON.parse(init!.body as string).value;
            if(config.lose==='PUT')throw new Error('raw secret must never escape');
            return json({key:'DATABASE_URL',value:db});
        }
        if(u.pathname.endsWith('/deploys') && method==='GET'){
            expect(u.searchParams.getAll('status')).toEqual(['created','queued','build_in_progress','update_in_progress','pre_deploy_in_progress','live']);
            return json(config.deployList??[
            ...(config.competitor?[{deploy:{id:'dep-competitor',status:'queued'}}]:[]),
            {deploy:{id:live?deployed.id:'dep-old',status:'live'}},
        ]);}
        if(method==='POST' && path.endsWith('/deploys')){
            if(config.lose==='POST')throw new Error('raw secret must never escape');
            live=true;
            return json({...deployed,...config.deploy},201);
        }
        if(path.endsWith('/deploys/'+deployed.id))return json({...deployed,status:'live',...config.deploy});
        throw Error('unexpected request');
    });
    const fence=vi.fn(async()=>config.fence?.()??true);
    const client=createRenderSwitchClient({service:{id,ownerId,environmentId,artifact},token:'synthetic-token-only-123456',bindings:[source,target],bothWritesFenced:fence,fetchImpl:fetchImpl as typeof fetch});
    return {requests,client,fence,activate:()=>client.activate({sourceId:'old',targetId:'new'}),verify:()=>client.verifyProviderDeployment({sourceId:'old',targetId:'new',deploymentId:deployed.id})};
}
describe('isolated Render switch client',()=>{
    it('writes one exact service-local variable, then triggers exact pinned artifact and verifies live',async()=>{
        const f=fixture(); expect(await f.activate()).toEqual({deploymentId:deployed.id});
        const writes=f.requests.filter(r=>r.method!=='GET');
        expect(writes).toEqual([
            {method:'PUT',path:'/v1/services/'+id+'/env-vars/DATABASE_URL',body:{value:target.databaseUrl},redirect:'error'},
            {method:'POST',path:'/v1/services/'+id+'/deploys',body:{commitId},redirect:'error'},
        ]);
        expect(await f.verify()).toBe('live');
        expect(f.fence.mock.calls.length).toBeGreaterThanOrEqual(5);
    });
    it.each([['free',true],['starter',false],[undefined,false],['FREE',false]] as const)('asserts exact provider Free plan %s',async(plan,expected)=>{
        const f=fixture({service:{serviceDetails:{plan}}});expect(await f.client.isFreeService()).toBe(expected);
        expect(f.requests.every(r=>r.method==='GET')).toBe(true);
    });
    it('rotates exact Auth.js secret only for explicitly supplied emergency deployment and rejects stale previous proof',async()=>{
        const f=fixture(),fp=(s:string)=>createHash('sha256').update(s).digest('hex'),previous='A'.repeat(43),next='B'.repeat(43);
        expect(await f.client.activate({sourceId:'old',targetId:'new',bootstrap:{previous:'a'.repeat(64),next:'b'.repeat(64)},
            authRotation:{previousFingerprint:fp(previous),nextSecret:next,nextFingerprint:fp(next)}})).toEqual({deploymentId:deployed.id});
        expect(f.requests.filter(r=>r.method==='PUT').map(r=>r.path)).toEqual(['/v1/services/'+id+'/env-vars/AUTH_SECRET','/v1/services/'+id+'/env-vars/MRNODE_RECOVERY_BOOTSTRAP_TOKEN','/v1/services/'+id+'/env-vars/DATABASE_URL']);
        expect(await f.client.verifyProviderDeployment({sourceId:'old',targetId:'new',deploymentId:deployed.id,authSecretFingerprint:fp(next)})).toBe('live');
        await expect(f.client.verifyProviderDeployment({sourceId:'old',targetId:'new',deploymentId:deployed.id,authSecretFingerprint:fp(previous)})).rejects.toThrow();
        const stale=fixture();await expect(stale.client.activate({sourceId:'old',targetId:'new',authRotation:{previousFingerprint:'0'.repeat(64),nextSecret:next,nextFingerprint:fp(next)}})).rejects.toThrow();
        expect(stale.requests.every(r=>r.method==='GET')).toBe(true);
    });
    it('sets only a separate exact bootstrap secret with previous-value guard, then pinned deploy',async()=>{
        const f=fixture();expect(await f.client.listServiceInstances()).toEqual([{id:'instance-old',createdAtMs:Date.parse('2026-12-22T12:00:00Z'),ready:true}]);
        expect(await f.client.activate({sourceId:'old',targetId:'new',bootstrap:{previous:'a'.repeat(64),next:'b'.repeat(64)}})).toEqual({deploymentId:deployed.id});
        expect(f.requests.filter(r=>r.method==='PUT').map(r=>r.path)).toEqual(['/v1/services/'+id+'/env-vars/MRNODE_RECOVERY_BOOTSTRAP_TOKEN','/v1/services/'+id+'/env-vars/DATABASE_URL']);
        const stale=fixture({bootstrap:'c'.repeat(64)});
        await expect(stale.client.activate({sourceId:'old',targetId:'new',bootstrap:{previous:'a'.repeat(64),next:'b'.repeat(64)}})).rejects.toThrow();
        expect(stale.requests.every(r=>r.method==='GET')).toBe(true);
        const malformed=fixture({instances:[{id:'instance',createdAt:'unknown',ready:true,status:'RUNNING'}]});
        await expect(malformed.client.listServiceInstances()).rejects.toThrow();
    });
    it.each([{ownerId:'tea-foreign'},{environmentId:'evm-foreign'},{id:'srv-foreign'},{autoDeployTrigger:'commit'},{autoDeploy:'yes'},{repo:'https://github.com/other/private'},{suspended:'suspended'},{type:'background_worker'}])('refuses changed scope or unsafe service %j',async(bad)=>{
        const f=fixture({service:bad});await expect(f.activate()).rejects.toThrow('Render switch needs reconciliation');
        expect(f.requests.every(r=>r.method==='GET')).toBe(true);
    });
    it('does not overwrite a changed or already-target environment value',async()=>{
        for(const startUrl of [target.databaseUrl,'postgresql://external.invalid/other']){
            const f=fixture({startUrl});await expect(f.activate()).rejects.toThrow();
            expect(f.requests.every(r=>r.method==='GET')).toBe(true);
        }
    });
    it('rejects concurrent deployments before touching env',async()=>{
        const f=fixture({competitor:true});await expect(f.activate()).rejects.toThrow();
        expect(f.requests.every(r=>r.method==='GET')).toBe(true);
    });
    it('refuses writes when the independent fence is missing',async()=>{
        const f=fixture({fence:()=>false});await expect(f.activate()).rejects.toThrow();expect(f.requests).toEqual([]);
    });
    it('rechecks the fence just before provider PUT and POST',async()=>{
        let rounds=0;const f=fixture({fence:()=>++rounds<3});await expect(f.activate()).rejects.toThrow();
        expect(f.requests.filter(r=>r.method!=='GET').map(r=>r.method)).toEqual(['PUT']);
    });
    it.each(['PUT','POST'] as const)('does not retry uncertain %s or expose exception content',async(lose)=>{
        const f=fixture({lose});await expect(f.activate()).rejects.toThrow(/^Render switch needs reconciliation$/);
        expect(f.requests.filter(r=>r.method===lose)).toHaveLength(1);
        if(lose==='PUT')expect(f.requests.filter(r=>r.method==='POST')).toHaveLength(0);
    });
    it('rejects incorrect deploy artifact even if provider reports accepted deployment',async()=>{
        const f=fixture({deploy:{commit:{id:'2'.repeat(40)}}});await expect(f.activate()).rejects.toThrow();
        expect(f.requests.filter(r=>r.method==='POST')).toHaveLength(1);
    });
    it('never treats a conflicting live or pending deployment as verified',async()=>{
        const f=fixture({startUrl:target.databaseUrl,deployList:[{deploy:{id:'dep-other',status:'live'}},{deploy:{id:'dep-result1',status:'live'}}]});
        await expect(f.verify()).rejects.toThrow(); expect(f.requests.every(r=>r.method==='GET')).toBe(true);
    });
    it('does not accept unchecked URL host, internal TLS or overridden connection options',()=>{
        for(const url of [
            target.databaseUrl.replace('new.invalid','other.invalid'),
            target.databaseUrl.replace('sslaccept=strict','sslaccept=accept_invalid_certs'),
            target.databaseUrl.replace('sslmode=require&sslaccept=strict','sslmode=verify-full'),
            target.databaseUrl+'&host=other.invalid',
            target.databaseUrl+'&sslmode=prefer',
        ]){
            expect(()=>createRenderSwitchClient({service:{id,ownerId,environmentId,artifact},token:'synthetic-token-only-123456',bindings:[source,{...target,databaseUrl:url}],bothWritesFenced:async()=>true})).toThrow();
        }
    });
});


// Observed on the real isolated image-backed Render service: repo and build
// source are absent, autoDeploy=yes and autoDeployTrigger=commit despite
// Render's documented lack of auto-deploy support for prebuilt images.
describe('image-only Render deployment defaults',()=>{
    const imageRepository='docker.io/library/python';
    const digest='sha256:'+'a'.repeat(64);
    const qaService={id,ownerId,environmentId,type:'web_service',suspended:'not_suspended',
        autoDeploy:'yes',autoDeployTrigger:'commit',imagePath:imageRepository+':3.12-slim'};
    function imageFixture(patch:Record<string,unknown>={}){
        let db=source.databaseUrl, live=false;
        const writes:Array<{method:string,path:string,body:unknown}>=[];
        const fetchImpl=vi.fn(async (url:URL|RequestInfo,init?:RequestInit)=>{
            const u=new URL(String(url));const method=init?.method??'GET';const path=u.pathname;
            const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
            if(method!=='GET')writes.push({method,path,body:init?.body?JSON.parse(init.body as string):undefined});
            if(path==='/v1/services/'+id)return json({...qaService,...patch});
            if(path.endsWith('/env-vars/DATABASE_URL')){
                if(method==='GET')return json({key:'DATABASE_URL',value:db});
                db=JSON.parse(init!.body as string).value;return json({key:'DATABASE_URL',value:db});
            }
            if(path.endsWith('/deploys') && method==='GET') return json([{deploy:{id:live?'dep-newimage':'dep-oldimage',status:'live'}}]);
            if(path.endsWith('/deploys') && method==='POST'){
                live=true;return json({id:'dep-newimage',status:'created',image:{sha:digest}},201);
            }
            if(path.endsWith('/deploys/dep-newimage'))return json({id:'dep-newimage',status:'live',image:{sha:digest}});
            throw Error('unexpected endpoint');
        });
        const client=createRenderSwitchClient({service:{id,ownerId,environmentId,artifact:{kind:'image',imageRepository,digest}},
            token:'synthetic-token-only-123456',bindings:[source,target],bothWritesFenced:async()=>true,fetchImpl:fetchImpl as typeof fetch});
        return {writes,client};
    }
    it('allows the actual default only when no Git repository or build source exists, and pins the exact image',async()=>{
        const f=imageFixture();
        expect(await f.client.activate({sourceId:'old',targetId:'new'})).toEqual({deploymentId:'dep-newimage'});
        expect(await f.client.verifyProviderDeployment({sourceId:'old',targetId:'new',deploymentId:'dep-newimage'})).toBe('live');
        expect(f.writes).toEqual([{method:'PUT',path:'/v1/services/'+id+'/env-vars/DATABASE_URL',body:{value:target.databaseUrl}},
            {method:'POST',path:'/v1/services/'+id+'/deploys',body:{imageUrl:imageRepository+'@'+digest}}]);
    });
    it.each([{repo:'https://github.com/example/real'},{buildSourceId:'bld-source'}, {imagePath:'docker.io/library/python-other:latest'},
        {autoDeployTrigger:'checksPass'},{autoDeploy:'unknown'}, {ownerId:'tea-other'}])('refuses ambiguous/mixed service %j before mutation',async(patch)=>{
        const f=imageFixture(patch);
        await expect(f.client.activate({sourceId:'old',targetId:'new'})).rejects.toThrow('Render switch needs reconciliation');
        expect(f.writes).toEqual([]);
    });
});
