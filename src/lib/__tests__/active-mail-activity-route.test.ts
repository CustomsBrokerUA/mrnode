// @vitest-environment node
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const m=vi.hoisted(()=>({auth:vi.fn(),user:vi.fn(),read:vi.fn(),claim:vi.fn(),send:vi.fn(),finish:vi.fn(),save:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/auth',()=>({auth:m.auth}));
vi.mock('@/lib/db',()=>({db:{user:{findUnique:m.user}}}));
vi.mock('@/lib/invitation-mail-health-store',()=>({readAutomaticMailHealth:m.read,claimActiveMailProbe:m.claim,finishActiveMailProbe:m.finish,saveActiveMailObservation:m.save}));
vi.mock('@/lib/invitation-email',()=>({runInvitationMailProbe:m.send}));
import {POST} from '@/app/api/mail-activity/route';
const user={id:'synthetic',email:'person@example.invalid'};
function request(origin='http://localhost',signal?:AbortSignal){return new Request('http://localhost/api/mail-activity',{method:'POST',headers:{origin},signal});}
beforeEach(()=>{vi.clearAllMocks();vi.stubEnv('MRNODE_INVITE_MONITOR_ACTIVE_ONLY','1');vi.stubEnv('MRNODE_INVITE_MONITOR_AUTO_HOURS','2');
    vi.stubEnv('MRNODE_MAIL_OBSERVER_PULL_URL','https://script.google.com/macros/s/test-only/exec');vi.stubEnv('MRNODE_MAIL_OBSERVER_KEY','a'.repeat(64));
    m.auth.mockResolvedValue({user});m.user.mockResolvedValue({email:user.email});m.read.mockResolvedValue(null);m.claim.mockResolvedValue(true);
    m.send.mockResolvedValue({kind:'unavailable'});m.finish.mockResolvedValue(undefined);
    vi.stubGlobal('fetch',vi.fn(async()=>Response.json({marker:'mrnode-mail-ready-v1',ready:true})));});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe('active mail route',()=>{
    it('does not run for disabled mode, missing config or cross origin',async()=>{
        vi.stubEnv('MRNODE_INVITE_MONITOR_ACTIVE_ONLY','0');expect((await POST(request())).status).toBe(404);
        vi.stubEnv('MRNODE_INVITE_MONITOR_ACTIVE_ONLY','1');expect((await POST(request('https://evil.invalid'))).status).toBe(403);
        vi.stubEnv('MRNODE_MAIL_OBSERVER_PULL_URL','');expect((await POST(request())).status).toBe(404);
        expect(m.read).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
    });
    it('denies anonymous and demo sessions',async()=>{
        m.auth.mockResolvedValueOnce(null);expect((await POST(request())).status).toBe(401);
        m.auth.mockResolvedValueOnce({user:{...user,email:'test@gmail.com'}});expect((await POST(request())).status).toBe(401);
        expect(m.read).not.toHaveBeenCalled();
    });
    it('does not claim or send when configured observer is actually unavailable',async()=>{
        vi.mocked(fetch).mockRejectedValueOnce(new Error('synthetic outage'));
        expect((await POST(request())).status).toBe(204);
        expect(m.claim).not.toHaveBeenCalled();expect(m.send).not.toHaveBeenCalled();
    });
    it('checks live account and claim before sending',async()=>{
        m.user.mockResolvedValueOnce(null);expect((await POST(request())).status).toBe(204);expect(m.send).not.toHaveBeenCalled();
        m.claim.mockResolvedValueOnce(false);expect((await POST(request())).status).toBe(204);expect(m.send).not.toHaveBeenCalled();
        expect((await POST(request())).status).toBe(204);expect(m.send).toHaveBeenCalledTimes(1);expect(m.finish).toHaveBeenCalledTimes(1);
    });
});
