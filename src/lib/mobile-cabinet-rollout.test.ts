import { afterEach, describe, expect, it, vi } from 'vitest';

import { isMobileCabinetRolloutEnabled } from './mobile-cabinet-rollout';

afterEach(() => vi.unstubAllEnvs());

describe('mobile cabinet rollout', () => {
    it.each([undefined, '0', 'true'])('defaults off unless the dedicated presentation flag is exactly 1 (%s)', (flag) => {
        vi.stubEnv('MRNODE_MOBILE_CABINET_ROLLOUT_ENABLED', flag);
        vi.stubEnv('MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED', '1');
        vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
        expect(isMobileCabinetRolloutEnabled(true)).toBe(false);
    });

    it('only enables the layout for a signed-in account', () => {
        vi.stubEnv('MRNODE_MOBILE_CABINET_ROLLOUT_ENABLED', '1');
        expect(isMobileCabinetRolloutEnabled(false)).toBe(false);
        expect(isMobileCabinetRolloutEnabled(true)).toBe(true);
    });
});
