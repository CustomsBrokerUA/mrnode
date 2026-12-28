import { auth } from '@/auth';
import { db } from '@/lib/db';
import { activeMailMonitorEnabled, createActiveMailTick } from '@/lib/active-mail-monitor';
import { activeObserverConfig, activeObserverReady, pullActiveMailObservation } from '@/lib/active-mail-observer-pull';
import { automaticMailProbeCadence } from '@/lib/invite-mail-observer';
import { runInvitationMailProbe } from '@/lib/invitation-email';
import { claimActiveMailProbe, finishActiveMailProbe, readAutomaticMailHealth,
    saveActiveMailObservation } from '@/lib/invitation-mail-health-store';

export const runtime='nodejs';
export const dynamic='force-dynamic';
let driver: ReturnType<typeof createActiveMailTick> | undefined;
let driverCadence: 1 | 2 | undefined;
const respond=(status=204)=>new Response(null,{status,headers:{'Cache-Control':'no-store'}});
function sameOrigin(request: Request) {
    const origin=request.headers.get('origin');
    if (!origin || request.headers.get('sec-fetch-site')==='cross-site') return false;
    const allowed=[new URL(request.url).origin,'https://mrnode.brokerua.com'];
    try { if(process.env.RENDER_EXTERNAL_URL) allowed.push(new URL(process.env.RENDER_EXTERNAL_URL).origin); } catch {}
    return allowed.includes(origin);
}
export async function POST(request: Request) {
    const cadence=automaticMailProbeCadence(process.env.MRNODE_INVITE_MONITOR_AUTO_HOURS);
    if(!activeMailMonitorEnabled()||!cadence||!activeObserverConfig())return respond(404);
    if(!sameOrigin(request)||request.headers.get('content-length')&&request.headers.get('content-length')!=='0')return respond(403);
    const user=(await auth())?.user;
    if(!user?.id||!user.email||user.email.toLowerCase()==='test@gmail.com')return respond(401);
    const stillAuthorized=async()=>{
        if(request.signal.aborted||!activeMailMonitorEnabled())return false;
        const account=(await auth())?.user;
        if(!account||account.id!==user.id||account.email!==user.email)return false;
        const current=await db.user.findUnique({where:{id:user.id},select:{email:true}});
        return !request.signal.aborted&&current?.email===user.email;
    };
    if(!driver||driverCadence!==cadence){
        driverCadence=cadence;
        driver=createActiveMailTick(cadence,{read:readAutomaticMailHealth,ready:activeObserverReady,claim:claimActiveMailProbe,
            send:runInvitationMailProbe,finish:finishActiveMailProbe,observe:pullActiveMailObservation,
            save:saveActiveMailObservation});
    }
    try {
        await driver(new Date(),stillAuthorized,request.signal);
        return respond();
    } catch { return respond(503); }
}
