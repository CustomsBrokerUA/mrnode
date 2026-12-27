import 'server-only';
import type { ActiveProbe, ProbeObservation } from './active-mail-monitor';
const unavailable: ProbeObservation = {mailbox:'unavailable'};

export function activeObserverConfig(url=process.env.MRNODE_MAIL_OBSERVER_PULL_URL,key=process.env.MRNODE_MAIL_OBSERVER_KEY) {
    if (!url || !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url) ||
        !key || !/^[a-f0-9]{64}$/.test(key)) return null;
    return {url,key};
}
async function smallJson(response: Response) {
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json') || !response.body) return null;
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
}
export async function pullActiveMailObservation(probe: ActiveProbe, now=new Date()): Promise<ProbeObservation> {
    const cfg=activeObserverConfig();
    const match=probe.subject?.match(/^\[MRNode automatic delivery check\] (\d{4}-\d{2}-\d{2}T\d{2}Z)$/);
    if (!cfg || !match || !probe.probeStartedAt || !probe.probeAcceptedAt ||
        now.getTime()-probe.probeAcceptedAt.getTime()<10*60_000) return unavailable;
    const signal=AbortSignal.timeout(8000);
    try {
        let response=await fetch(cfg.url,{method:'POST',redirect:'manual',cache:'no-store',signal,
            headers:{'Content-Type':'application/json'},body:JSON.stringify({key:cfg.key,slot:match[1],
                startedAt:probe.probeStartedAt.toISOString(),acceptedAt:probe.probeAcceptedAt.toISOString()})});
        // Apps Script ContentService redirects to an official Google content URL; never send the key again.
        if ([301,302,303].includes(response.status)) {
            const url=new URL(response.headers.get('location')||'');
            if(url.protocol!=='https:'||url.hostname!=='script.googleusercontent.com'||url.username||url.password||url.port) return unavailable;
            response=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal});
        }
        const v=await smallJson(response);
        if(v?.marker!=='mrnode-mail-pull-v1'||v.slot!==match[1]||
            !['inbox','spam','missing','unavailable'].includes(v.mailbox)) return unavailable;
        if(v.mailbox==='inbox'||v.mailbox==='spam'){
            const receivedAt=new Date(v.receivedAt);
            if(!Number.isFinite(receivedAt.getTime())||receivedAt<probe.probeStartedAt||receivedAt>now)return unavailable;
            return {mailbox:v.mailbox,receivedAt};
        }
        if(v.receivedAt!==undefined)return unavailable;
        return {mailbox:v.mailbox};
    } catch { return unavailable; }
}
