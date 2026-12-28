import 'server-only';
import type { ActiveProbe, ProbeObservation } from './active-mail-monitor';
const unavailable: ProbeObservation = {mailbox:'unavailable'};

export function activeObserverConfig(url=process.env.MRNODE_MAIL_OBSERVER_PULL_URL,key=process.env.MRNODE_MAIL_OBSERVER_KEY) {
    if (!url || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url) ||
        !key || !/^[a-f0-9]{64}$/.test(key)) return null;
    return {url,key};
}
type ObserverConfig=NonNullable<ReturnType<typeof activeObserverConfig>>;
async function smallJson(response: Response) {
    if (!response.ok || response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json' || !response.body) {
        await response.body?.cancel().catch(()=>{});return null;
    }
    const reader=response.body.getReader(); let bytes=0, raw=''; const decoder=new TextDecoder();
    try {
        for (;;) {
            const {done,value}=await reader.read();
            if(done)break;
            bytes+=value.length;
            if(bytes>512){await reader.cancel();return null;}
            raw+=decoder.decode(value,{stream:true});
        }
        return JSON.parse(raw+decoder.decode());
    } catch { return null; }
    finally{reader.releaseLock();}
}
async function observerJson(cfg:ObserverConfig,payload:Record<string,string>,requestSignal?:AbortSignal) {
    if(requestSignal?.aborted)return null;
    const timeout=AbortSignal.timeout(8000);
    const signal=requestSignal?AbortSignal.any([timeout,requestSignal]):timeout;
    try {
        let response=await fetch(cfg.url,{method:'POST',redirect:'manual',cache:'no-store',signal,
            headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,key:cfg.key})});
        // ContentService redirects to a one-time official Google content URL.
        // 307/308 or any foreign destination must never replay the secret POST.
        if ([301,302,303].includes(response.status)) {
            const location=response.headers.get('location')||'';
            await response.body?.cancel().catch(()=>{});
            if(!location||location.length>4096)return null;
            const url=new URL(location);
            if(url.protocol!=='https:'||url.hostname!=='script.googleusercontent.com'||url.username||url.password||
                url.port||url.pathname!=='/macros/echo'||url.hash)return null;
            response=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal});
        }
        return await smallJson(response);
    } catch { return null; }
}
export async function activeObserverReady(signal?:AbortSignal):Promise<boolean> {
    const cfg=activeObserverConfig();
    if(!cfg)return false;
    const result=await observerJson(cfg,{request:'ready'},signal);
    return result?.marker==='mrnode-mail-ready-v1'&&result.ready===true&&
        Object.keys(result).sort().join(',')==='marker,ready';
}
export async function pullActiveMailObservation(probe: ActiveProbe, now=new Date()): Promise<ProbeObservation> {
    const cfg=activeObserverConfig();
    const match=probe.subject?.match(/^\[MRNode automatic delivery check\] (\d{4}-\d{2}-\d{2}T\d{2}Z)$/);
    if (!cfg || !match || !probe.probeStartedAt || !probe.probeAcceptedAt ||
        now.getTime()-probe.probeAcceptedAt.getTime()<10*60_000) return unavailable;
    const v=await observerJson(cfg,{slot:match[1],startedAt:probe.probeStartedAt.toISOString(),
        acceptedAt:probe.probeAcceptedAt.toISOString()});
    if(v?.marker!=='mrnode-mail-pull-v1'||v.slot!==match[1]||
        !['inbox','spam','missing','unavailable'].includes(v.mailbox)) return unavailable;
    if(v.mailbox==='inbox'||v.mailbox==='spam'){
        if(Object.keys(v).sort().join(',')!=='mailbox,marker,receivedAt,slot')return unavailable;
        const receivedAt=new Date(v.receivedAt);
        if(!Number.isFinite(receivedAt.getTime())||receivedAt<probe.probeStartedAt||receivedAt>now)return unavailable;
        return {mailbox:v.mailbox,receivedAt};
    }
    if(Object.keys(v).sort().join(',')!=='mailbox,marker,slot')return unavailable;
    return {mailbox:v.mailbox};
}
