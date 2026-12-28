// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { activeMailProbeSlot, createActiveMailTick } from '../active-mail-monitor';

const now = new Date('2026-12-27T11:51:00Z');
const state = {
    subject: '[MRNode automatic delivery check] 2026-12-27T10Z',
    probeStartedAt: new Date('2026-12-27T11:30:00Z'),
    probeAcceptedAt: new Date('2026-12-27T11:30:02Z'),
    observedAt: new Date('2026-12-27T11:30:02Z'),
    status: 'waiting',
};

function deps(row: any = null) {
    return {
        read: vi.fn(async () => row),
        ready: vi.fn(async () => true),
        claim: vi.fn(async () => true),
        send: vi.fn(async () => ({ accepted: true as const, subject: state.subject })),
        finish: vi.fn(async () => {}),
        observe: vi.fn(async () => ({ mailbox: 'inbox' as const, receivedAt: new Date('2026-12-27T11:30:05Z') })),
        save: vi.fn(async () => {}),
    };
}

describe('active-session only mail check', () => {
    it('uses the current two-hour bucket even after the old five-minute window', () => {
        expect(activeMailProbeSlot(now, 2).toISOString()).toBe('2026-12-27T10:00:00.000Z');
    });
    it('starts no work without currently authorized activity, or when a request aborts', async () => {
        const d = deps(), tick = createActiveMailTick(2, d);
        await tick(now, async () => false);
        expect(d.read).not.toHaveBeenCalled();
        expect(d.send).not.toHaveBeenCalled();
        const c = new AbortController(); c.abort();
        await tick(now, async () => true, c.signal);
        expect(d.claim).not.toHaveBeenCalled();
    });
    it('requires durable claim before a submission and uses one current slot', async () => {
        const d = deps(), tick = createActiveMailTick(2,d);
        d.claim.mockResolvedValue(false);
        await tick(now, async () => true);
        expect(d.send).not.toHaveBeenCalled();
        d.claim.mockResolvedValue(true);
        await tick(now, async () => true);
        expect(d.send).toHaveBeenCalledWith(new Date('2026-12-27T10:00:00Z'), 'automatic');
        expect(d.finish).toHaveBeenCalledTimes(1);
    });
    it('rechecks authorization after claiming a slot and before the provider call',async()=>{
        const d=deps(),tick=createActiveMailTick(2,d);
        const authorized=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        await tick(now,authorized);
        expect(d.claim).toHaveBeenCalledTimes(1);
        expect(d.send).not.toHaveBeenCalled();
        expect(d.finish).toHaveBeenCalledWith(state.subject,now,{kind:'unavailable'});
    });
    it('fails closed on runtime readiness failure before claim or send',async()=>{
        const d=deps(),tick=createActiveMailTick(2,d);
        d.ready.mockResolvedValueOnce(false);
        await tick(now,async()=>true);
        expect(d.ready).toHaveBeenCalledTimes(1);
        expect(d.claim).not.toHaveBeenCalled();expect(d.send).not.toHaveBeenCalled();
        await tick(now,async()=>true);
        expect(d.claim).toHaveBeenCalledTimes(1);expect(d.send).toHaveBeenCalledTimes(1);
    });
    it('rechecks the active account after readiness before claiming',async()=>{
        const d=deps(),tick=createActiveMailTick(2,d);
        const auth=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
        await tick(now,auth);
        expect(d.ready).toHaveBeenCalledTimes(1);expect(d.claim).not.toHaveBeenCalled();expect(d.send).not.toHaveBeenCalled();
    });
    it('does not replay a legacy observer row in the same UTC bucket, but allows a later bucket',async()=>{
        const legacy={...state,subject:null,probeAcceptedAt:null,probeStartedAt:new Date('2026-12-27T10:00:00Z'),status:'delivered'};
        const d=deps(legacy),tick=createActiveMailTick(2,d);
        await tick(now,async()=>true);
        expect(d.ready).not.toHaveBeenCalled();expect(d.claim).not.toHaveBeenCalled();expect(d.send).not.toHaveBeenCalled();
        await tick(new Date('2026-12-27T12:10:00Z'),async()=>true);
        expect(d.ready).toHaveBeenCalledTimes(1);expect(d.claim).toHaveBeenCalledWith('[MRNode automatic delivery check] 2026-12-27T12Z',new Date('2026-12-27T12:10:00Z'));
    });
    it('reads the mailbox only for a confirmed submission at least ten minutes ago', async () => {
        const d = deps(state);
        await createActiveMailTick(2,d)(now, async () => true);
        expect(d.observe).toHaveBeenCalledTimes(1);
        expect(d.ready).not.toHaveBeenCalled();
        expect(d.save).toHaveBeenCalledTimes(1);
        expect(d.send).not.toHaveBeenCalled();
        const waiting=deps({...state,probeAcceptedAt: new Date('2026-12-27T11:49:00Z')});
        await createActiveMailTick(2,waiting)(now, async () => true);
        expect(waiting.observe).not.toHaveBeenCalled();
        const notSent=deps({...state,probeAcceptedAt:null,status:'sending'});
        await createActiveMailTick(2,notSent)(now,async()=>true);
        expect(notSent.observe).not.toHaveBeenCalled();
        expect(notSent.send).not.toHaveBeenCalled();
    });
    it('does not replay an already finished slot', async () => {
        const d=deps({...state,status:'delivered'});
        await createActiveMailTick(2,d)(now,async()=>true);
        expect(d.send).not.toHaveBeenCalled();
        expect(d.observe).not.toHaveBeenCalled();
    });
});
