import { activeMailMonitorEnabled } from '@/lib/active-mail-monitor';
import { automaticMailProbeCadence, observerAuthorized, parseObserverResult } from '@/lib/invite-mail-observer';
import { recordAutomaticMailHealth } from '@/lib/invitation-mail-health-store';

export const runtime = 'nodejs';

export async function POST(request: Request) {
    const headers = { 'Cache-Control': 'no-store' };
    const cadence = automaticMailProbeCadence(process.env.MRNODE_INVITE_MONITOR_AUTO_HOURS);
    if (activeMailMonitorEnabled() || !cadence || !observerAuthorized(request.headers.get('authorization'), process.env.MRNODE_MAIL_OBSERVER_KEY)) {
        return new Response(null, { status: 404, headers });
    }
    if (!request.headers.get('content-type')?.startsWith('application/json')) {
        return new Response(null, { status: 415, headers });
    }
    const reader = request.body?.getReader();
    if (!reader) return new Response(null, { status: 400, headers });
    const decoder = new TextDecoder();
    let raw = '', size = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > 512) {
                await reader.cancel();
                return new Response(null, { status: 413, headers });
            }
            raw += decoder.decode(value, { stream: true });
        }
        raw += decoder.decode();
        const now = new Date();
        const input = parseObserverResult(JSON.parse(raw), now, cadence);
        if (!input) return new Response(null, { status: 400, headers });
        try {
            return Response.json(await recordAutomaticMailHealth(input, now), { headers });
        } catch {
            return new Response(null, { status: 503, headers });
        }
    } catch {
        return new Response(null, { status: 400, headers });
    }
}
