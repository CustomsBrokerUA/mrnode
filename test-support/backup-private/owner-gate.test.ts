// @vitest-environment node
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { makeBackupPreviewGate } from './owner-gate';

const token = randomBytes(32).toString('base64url');
const origin = 'https://mrnode-preview.example.invalid';
const time = Date.parse('2026-12-21T13:20:00Z');
const good = { origin, token, expires: new Date(time + 3_600_000).toISOString() };
const header = (password = token, user = 'owner') => 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
function fixture() {
    const serve = vi.fn(async (_req: Request) => Response.json({ ok: true }, { headers: {'Cache-Control':'public'} }));
    let stamp = time;
    return { serve, gate: makeBackupPreviewGate(good, serve, () => stamp), advance: () => { stamp += 3_600_001; } };
}
describe('private synthetic preview gate', () => {
    it('fails startup without exact HTTPS, a generated key or bounded expiry', () => {
        const noop = async () => new Response();
        for (const overrides of [{token:undefined}, {token:'a'.repeat(43)}, {origin:'http://preview.example.invalid'}, {origin:origin+'/'}, {expires:new Date(time + 49*3600_000).toISOString()}]) {
            expect(() => makeBackupPreviewGate({...good, ...overrides}, noop, () => time)).toThrow();
        }
    });
    it('blocks anonymous and wrong identity from pages, scripts, or mutation routes', async () => {
        const {gate,serve}=fixture();
        for (const path of ['/', '/assets/app.js', '/__fixture/backup-download']) {
            expect((await gate(new Request(origin+path))).status).toBe(401);
            expect((await gate(new Request(origin+path, {headers:{authorization:header(token,'somebody')}}))).status).toBe(401);
            expect((await gate(new Request(origin+path, {headers:{authorization:header('fixture-password')}}))).status).toBe(401);
        }
        expect(serve).not.toHaveBeenCalled();
    });
    it('rejects wrong origin, including mutation with valid viewer credentials', async () => {
        const {gate,serve}=fixture();
        expect((await gate(new Request('https://wrong.example.invalid/', {headers:{authorization:header()}}))).status).toBe(404);
        expect((await gate(new Request(origin+'/action',{ method:'POST', headers:{authorization:header(), origin:'https://wrong.example.invalid'}, body:'x' }))).status).toBe(403);
        expect(serve).not.toHaveBeenCalled();
    });
    it('allows only the configured client through and strips credentials from the app', async () => {
        const {gate,serve}=fixture();
        const res = await gate(new Request(origin+'/action',{ method:'POST', headers:{authorization:header(), origin}, body:'x' }));
        expect(res.status).toBe(200);
        expect(serve.mock.calls[0][0].headers.get('authorization')).toBeNull();
        expect(await serve.mock.calls[0][0].text()).toBe('x');
        expect(res.headers.get('cache-control')).toBe('private, no-store');
    });
    it('returns empty readiness without authorization but expires the entire site', async () => {
        const {gate,serve,advance}=fixture();
        const ready=await gate(new Request(origin+'/__ready'));
        expect(ready.status).toBe(204);
        expect(await ready.text()).toBe('');
        advance();
        expect((await gate(new Request(origin+'/', {headers:{authorization:header()}}))).status).toBe(410);
        expect(serve).not.toHaveBeenCalled();
    });
});
