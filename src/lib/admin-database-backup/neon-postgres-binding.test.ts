// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {createNeonPostgresBindingObserver,neonPostgresResourceId} from './neon-postgres-binding';

const identity={projectId:'fictional-source-1234',branchId:'br-fictional-1234',endpointId:'ep-fictional-1234',databaseId:321};
const orgId='org-fictional-1234',regionId='aws-eu-central-1',operatorToken='fictional-project-scoped-token';
const proxy='c-9.eu-central-1.aws.neon.tech',host=identity.endpointId+'.'+proxy;
const expected={entryId:'source',entryRevision:1,providerResource:neonPostgresResourceId(identity),destination:{host,port:5432,database:'neondb'}};
const project={id:identity.projectId,org_id:orgId,region_id:regionId};
const branch={id:identity.branchId,project_id:identity.projectId,current_state:'ready',default:true,primary:true};
const endpoint={id:identity.endpointId,project_id:identity.projectId,branch_id:identity.branchId,host,proxy_host:proxy,
    type:'read_write',current_state:'active',disabled:false,pooler_enabled:false};
const databaseOwner='neondb_owner';
const db={id:identity.databaseId,name:'neondb',branch_id:identity.branchId,owner_name:databaseOwner};
const prefix='https://console.neon.tech/api/v2/projects/'+identity.projectId;
const branchPath='/branches/'+identity.branchId,endpointPath='/endpoints/'+identity.endpointId,dbPath=branchPath+'/databases/neondb';
const signal=new AbortController().signal;
type Fixture={project?:unknown;branch?:unknown;endpoint?:unknown;db?:unknown;lateBranch?:unknown;lateEndpoint?:unknown;lateDb?:unknown;lateProject?:unknown;response?:Response;abort?:boolean};
function setup(fixture:Fixture={}){
    let branchCalls=0,endpointCalls=0,dbCalls=0,projectCalls=0;
    const fetchImpl=vi.fn(async(url:RequestInfo|URL,_options?:RequestInit)=>{
        const suffix=String(url).slice(prefix.length);
        if(fixture.abort)throw new Error('unavailable');
        if(fixture.response)return fixture.response;
        if(suffix==='')return Response.json({project:++projectCalls===2?(fixture.lateProject??fixture.project??project):(fixture.project??project)});
        if(suffix===endpointPath)return Response.json({endpoint:++endpointCalls===2?(fixture.lateEndpoint??fixture.endpoint??endpoint):(fixture.endpoint??endpoint)});
        if(suffix===branchPath)return Response.json({branch:++branchCalls===2?(fixture.lateBranch??fixture.branch??branch):(fixture.branch??branch)});
        if(suffix===dbPath)return Response.json({database:++dbCalls===2?(fixture.lateDb??fixture.db??db):(fixture.db??db)});
        return new Response(null,{status:404});
    });
    const observe=createNeonPostgresBindingObserver({expected,orgId,regionId,databaseOwner,identity,operatorToken,fetchImpl});
    return {observe,fetchImpl};
}
it('pins org, root branch, exact direct endpoint, database ID; rechecks routing and never requests credentials',async()=>{
    const f=setup(),result=await f.observe(signal);
    expect(result).toEqual({binding:'exclusive-direct',providerResource:expected.providerResource,destination:expected.destination});
    expect(f.fetchImpl.mock.calls.map(([url])=>url)).toEqual([
        prefix,prefix+branchPath,prefix+endpointPath,prefix+dbPath,prefix,prefix+branchPath,prefix+endpointPath,prefix+dbPath]);
    for(const [,options] of f.fetchImpl.mock.calls){
        expect(options).toMatchObject({method:'GET',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+operatorToken,Accept:'application/json'}});
    }
    expect(JSON.stringify(result)).not.toContain(operatorToken);
});
it('rejects mismatched project, account or region before looking up the branch',async()=>{
    for(const patch of [{id:'another'},{org_id:'org-other'},{region_id:'aws-us-west-2'}]){
        const f=setup({project:{...project,...patch}});
        expect(await f.observe(signal)).toBeNull();expect(f.fetchImpl).toHaveBeenCalledTimes(1);
    }
});
it('rejects a child or non-default branch, wrong project/ID, pending or non-ready status',async()=>{
    for(const patch of [{parent_id:'br-parent'},{default:false},{primary:false},{id:'br-other'},{project_id:'other'},
        {current_state:'creating'},{pending_state:'archived'}]){
        expect(await setup({branch:{...branch,...patch}}).observe(signal)).toBeNull();
    }
});
it('rejects a wrong, pooled, redirected, disabled, idle, pending or read-only endpoint',async()=>{
    for(const patch of [{host:'ep-other.'+proxy},{host:identity.endpointId+'-pooler.'+proxy},{proxy_host:'another.eu-central-1.aws.neon.tech'},
        {branch_id:'br-other'},{project_id:'other'},{id:'ep-other'},{type:'read_only'},{current_state:'idle'},
        {pending_state:'idle'},{disabled:true},{pooler_enabled:true},{pooler_enabled:undefined}]){
        expect(await setup({endpoint:{...endpoint,...patch}}).observe(signal)).toBeNull();
    }
});
it('rejects the same name on a different database or a substituted branch; rejects routing changes after the first observation',async()=>{
    for(const patch of [{id:999},{name:'another'},{branch_id:'br-other'},{id:'321'},{owner_name:'another'}]){
        expect(await setup({db:{...db,...patch}}).observe(signal)).toBeNull();
    }
    expect(await setup({lateBranch:{...branch,default:false}}).observe(signal)).toBeNull();
    expect(await setup({lateEndpoint:{...endpoint,disabled:true}}).observe(signal)).toBeNull();
    expect(await setup({lateDb:{...db,id:987}}).observe(signal)).toBeNull();
    expect(await setup({lateProject:{...project,org_id:'org-other'}}).observe(signal)).toBeNull();
});
it('fails closed on missing, ambiguous, non-JSON, oversized, denied or cancelled provider evidence',async()=>{
    for(const response of [
        new Response(null,{status:404}),new Response(null,{status:403}),new Response(null,{status:302}),
        new Response('{"project":{}}'),new Response('{invalid',{headers:{'content-type':'application/json'}}),
        Response.json({project:null}),Response.json({project:{...project,padding:'x'.repeat(65536)}}),
    ]){
        expect(await setup({response}).observe(signal)).toBeNull();
    }
    expect(await setup({abort:true}).observe(signal)).toBeNull();
    const f=setup();expect(await f.observe(AbortSignal.abort())).toBeNull();expect(f.fetchImpl).not.toHaveBeenCalled();
});
it('refuses bad configuration, pool host, lookalike domain or mutable/missing physical resource ID before fetch',()=>{
    const verify=(target=expected)=>createNeonPostgresBindingObserver({expected:target,orgId,regionId,databaseOwner,identity,operatorToken});
    for(const bad of [
        {...expected,providerResource:identity.projectId},
        {...expected,destination:{...expected.destination,host:identity.endpointId+'-pooler.'+proxy}},
        {...expected,destination:{...expected.destination,host:host+'.invalid'}},
        {...expected,destination:{...expected.destination,host:identity.endpointId+'.c-9.us-east-2.aws.neon.tech'}},
        {...expected,destination:{...expected.destination,port:6432}},
        {...expected,destination:{...expected.destination,database:'../neondb'}},
    ])expect(()=>verify(bad)).toThrow();
    expect(()=>neonPostgresResourceId({...identity,databaseId:0})).toThrow();
    expect(()=>neonPostgresResourceId({...identity,projectId:'../../bad'})).toThrow();
});
