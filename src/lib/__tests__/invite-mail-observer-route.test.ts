// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/internal/mail-health/route';

const mocked = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/invitation-mail-health-store', () => ({ recordAutomaticMailHealth: mocked.save }));

const key = 'c'.repeat(64);
const payload = JSON.stringify({ slot: '2026-12-09T04Z', mailbox: 'inbox', receivedAt: '2026-12-09T04:02:00Z' });
function request(body = payload, auth?: string) {
    return new Request('http://localhost/api/internal/mail-health', {
        method: 'POST', body,
        headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    });
}

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T04:22:00Z'));
    vi.stubEnv('MRNODE_MAIL_OBSERVER_KEY', key);
    vi.stubEnv('MRNODE_INVITE_MONITOR_AUTO_HOURS', '2');
    vi.stubEnv('MRNODE_INVITE_MONITOR_ACTIVE_ONLY','0');
    mocked.save.mockReset();
    mocked.save.mockResolvedValue({ saved: true, cleanup: true });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
});

describe('scheduled delivery route', () => {
    it('does not write state without the scoped token or when disabled', async () => {
        expect((await POST(request())).status).toBe(404);
        vi.stubEnv('MRNODE_MAIL_OBSERVER_KEY', undefined);
        expect((await POST(request(payload, 'Bearer ' + key))).status).toBe(404);
        expect(mocked.save).not.toHaveBeenCalled();
    });
    it('rejects the old scheduled push when active-only mode is selected',async()=>{
        vi.stubEnv('MRNODE_INVITE_MONITOR_ACTIVE_ONLY','1');
        expect((await POST(request(payload,'Bearer '+key))).status).toBe(404);
        expect(mocked.save).not.toHaveBeenCalled();
    });
    it('refuses arbitrary fields and oversize payloads', async () => {
        expect((await POST(request('{"arbitrary":true}', 'Bearer ' + key))).status).toBe(400);
        expect((await POST(request('x'.repeat(513), 'Bearer ' + key))).status).toBe(413);
        expect(mocked.save).not.toHaveBeenCalled();
    });
    it('acknowledges only after the backend confirms a durable write', async () => {
        const good = await POST(request(payload, 'Bearer ' + key));
        expect(good.headers.get('Cache-Control')).toBe('no-store');
        expect(await good.json()).toEqual({ saved: true, cleanup: true });
        mocked.save.mockRejectedValue(new Error('synthetic DB unavailable'));
        expect((await POST(request(payload, 'Bearer ' + key))).status).toBe(503);
    });
});
