// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

afterEach(() => vi.unstubAllEnvs());

describe('wake readiness', () => {
    it('returns a fixed marker, no private payload, and no caching, with flag off by default', async () => {
        vi.stubEnv('MRNODE_WAKE_SCREEN_ENABLED', undefined);
        const res = GET();
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(await res.json()).toEqual({ marker: 'mrnode-ready-v1', enabled: false });
    });
    it('only enables with the exact opt-in value, not a truthy string', async () => {
        vi.stubEnv('MRNODE_WAKE_SCREEN_ENABLED', 'true');
        expect(await GET().json()).toEqual({ marker: 'mrnode-ready-v1', enabled: false });
        vi.stubEnv('MRNODE_WAKE_SCREEN_ENABLED', '1');
        expect(await GET().json()).toEqual({ marker: 'mrnode-ready-v1', enabled: true });
    });
});
