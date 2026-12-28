// Owner-local Render service adapter. No token or provider selectors from the browser.
import {randomBytes} from 'node:crypto';
import {verifyConnectionProof} from '../../src/lib/database-management/connection-proof.mjs';
const fail=code=>Object.assign(Error(code),{code});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const allowedVars=new Set(['DATABASE_URL','MRNODE_MANAGER_PROBE_TOKEN']);
const pendingStatuses=new Set(['created','queued','build_in_progress','update_in_progress','pre_deploy_in_progress']);
const deployIdValid=id=>typeof id==='string'&&/^dep-[a-z0-9]+$/.test(id);
export function createRenderOperator(c,{fetchImpl=fetch,sleep=wait}={}){
    if(!/^srv-[a-z0-9]+$/.test(c.serviceId)||!/^tea-[a-z0-9]+$/.test(c.ownerId)||!/^evm-[a-z0-9]+$/.test(c.environmentId)||!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(c.repository)||!/^\w[\w.-]*$/.test(c.serviceName)||!/^\w[\w.-]*$/.test(c.branch)||!/^([0-9a-f]{40})$/.test(c.commit)||!c.token||!/^([a-f0-9]{64})$/.test(c.probeToken)||!c.host?.endsWith('.aivencloud.com')||!Number.isInteger(c.port))throw fail('render_config_invalid');
    const web=new URL(c.webOrigin);if(web.protocol!=='https:'||web.origin!==c.webOrigin)throw fail('render_config_invalid');
    const root='https://api.render.com/v1/services/'+c.serviceId;
    let stoppedSource=null;
    const api=async(method,path,body)=>{
        try{
            const r=await fetchImpl(root+path,{method,redirect:'error',headers:{Authorization:'Bearer '+c.token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
            if(!r.ok)throw fail('render_request_failed');
            if(r.status===204)return null;
            const text=await r.text();return text?JSON.parse(text):null;
        }catch{throw fail('render_request_failed');}
    };
    async function service(suspended){
        const s=await api('GET','');
        if(s?.id!==c.serviceId||s.ownerId!==c.ownerId||s.environmentId!==c.environmentId||s.name!==c.serviceName||s.type!=='web_service'||s.repo!==c.repository||s.branch!==c.branch||s.serviceDetails?.plan!=='free'||(s.autoDeploy!=='no'&&s.autoDeploy!==false)||!(s.autoDeployTrigger===undefined||s.autoDeployTrigger==='off')||(suspended!==undefined&&s.suspended!==(suspended?'suspended':'not_suspended')))throw fail('render_service_mismatch');
        return s;
    }
    async function getVar(k){if(!allowedVars.has(k))throw fail('render_variable_scope');const v=await api('GET','/env-vars/'+k);if(v?.key!==k||typeof v.value!=='string')throw fail('render_variable_uncertain');return v.value;}
    function matchesUrl(value,e){
        try{const u=new URL(value);return ['postgres:','postgresql:'].includes(u.protocol)&&u.hostname===c.host&&Number(u.port)===c.port&&decodeURIComponent(u.pathname.slice(1))===e.name&&decodeURIComponent(u.username)===e.role&&!!u.password&&u.searchParams.get('sslmode')==='require'&&u.searchParams.get('sslaccept')==='strict'&&u.searchParams.get('sslcert')===c.webCaFile&&u.searchParams.get('connection_limit')==='2'&&[...u.searchParams.keys()].every(k=>['sslmode','sslaccept','sslcert','schema','connection_limit','pool_timeout','connect_timeout'].includes(k)&&u.searchParams.getAll(k).length===1);}
        catch{return false;}
    }
    async function binding(e){if(!matchesUrl(await getVar('DATABASE_URL'),e)||await getVar('MRNODE_MANAGER_PROBE_TOKEN')!==c.probeToken)throw fail('render_binding_mismatch');}
    async function deploys(){
        const rows=await api('GET','/deploys?limit=10');
        if(!Array.isArray(rows)||rows.some(r=>!r?.deploy||!deployIdValid(r.deploy.id)))throw fail('render_deploy_uncertain');
        return rows.map(r=>r.deploy);
    }
    function exactLive(rows){
        if(rows.some(d=>pendingStatuses.has(d.status)))return null;
        const live=rows.filter(d=>d.status==='live');
        return live.length===1&&live[0].commit?.id===c.commit?live[0].id:null;
    }
    async function hasExactLive(){return !!exactLive(await deploys());}
    async function proof(e){
        const challenge=randomBytes(32).toString('hex');
        try{const response=await fetchImpl(c.webOrigin+'/api/admin/backups/connection-proof',{redirect:'error',cache:'no-store',headers:{'X-MRNode-Probe':c.probeToken,'X-MRNode-Challenge':challenge},signal:AbortSignal.timeout(30000)});
            return response.ok&&verifyConnectionProof(await response.json(),{...e,commit:c.commit},challenge,c.archiveSigner);}
        catch{return false;}
    }
    async function assertActive(e){await service(false);await binding(e);if(!await hasExactLive()||!await proof(e))throw fail('live_connection_unconfirmed');}
    async function stop(e){
        await assertActive(e);stoppedSource={...e};await api('POST','/suspend');
        for(let i=0;i<30;i++){const s=await service();if(s.suspended==='suspended')return;await sleep(2000);}
        throw fail('render_stop_unconfirmed');
    }
    async function assertStopped(e){await service(true);await binding(e);}
    async function resumeAndVerify(e){
        // Only the current pinned release may be activated. If Render chooses another commit, fail closed.
        await service(true);await binding(e);await api('POST','/resume');
        const deadline=Date.now()+240000;
        for(let i=0;i<40&&Date.now()<deadline;i++){const s=await service();if(s.suspended==='not_suspended'&&await hasExactLive()&&await proof(e))return;await sleep(3000);}
        throw fail('render_resume_unconfirmed');
    }
    async function activate(target,runtime){
        await service(true);
        if(!stoppedSource)throw fail('render_stop_unconfirmed');
        await binding(stoppedSource);
        const previousDeploy=exactLive(await deploys());
        if(!previousDeploy)throw fail('render_deploy_uncertain');
        const e={...target,role:runtime.role};
        const u=new URL('postgresql://placeholder@'+c.host+':'+c.port+'/'+target.name);
        u.username=runtime.role;u.password=runtime.password;u.searchParams.set('sslmode','require');u.searchParams.set('sslaccept','strict');u.searchParams.set('sslcert',c.webCaFile);u.searchParams.set('connection_limit','2');u.searchParams.set('schema','public');
        if(!matchesUrl(u.toString(),e))throw fail('render_binding_mismatch');
        // Only this exact, service-local key is changed; never replace the entire env list.
        await api('PUT','/env-vars/DATABASE_URL',{value:u.toString()});
        await binding(e);
        // Resume does not apply a changed environment to the previous deployment.
        // Request one new pinned deployment; never replay a failed/uncertain POST.
        await service(true);await api('POST','/resume');
        let resumed=false;
        for(let i=0;i<30;i++){if((await service()).suspended==='not_suspended'){resumed=true;break;}await sleep(2000);}
        if(!resumed)throw fail('render_resume_unconfirmed');
        await binding(e);
        // Refuse to compete with an unexpected deployment after resume.
        if(exactLive(await deploys())!==previousDeploy)throw fail('render_deploy_uncertain');
        const started=await api('POST','/deploys',{commitId:c.commit});
        if(!deployIdValid(started?.id)||started.id===previousDeploy||(started.commit?.id!==undefined&&started.commit.id!==c.commit))throw fail('render_deploy_uncertain');
        const deadline=Date.now()+480000;
        for(let i=0;i<48&&Date.now()<deadline;i++){
            await service(false);
            const rows=await deploys(),requested=rows.find(d=>d.id===started.id);
            // A competing deployment, wrong release or known terminal failure needs owner review.
            if(rows.some(d=>d.id!==started.id&&pendingStatuses.has(d.status)))throw fail('render_deploy_uncertain');
            if(requested&&(requested.commit?.id!==c.commit||(!pendingStatuses.has(requested.status)&&requested.status!=='live')))throw fail('render_deploy_uncertain');
            const live=exactLive(rows);
            if(live&&live!==previousDeploy&&live!==started.id)throw fail('render_deploy_uncertain');
            if(live===started.id){await binding(e);if(await proof(e)){await service(false);await binding(e);if(exactLive(await deploys())===started.id)return;throw fail('render_deploy_uncertain');}}
            await sleep(10000);
        }
        throw fail('render_resume_unconfirmed');
    }
    return {assertActive,assertStopped,stop,activate,resumeUnchanged:resumeAndVerify};
}
