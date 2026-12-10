import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readPilotSync, savePilotCustomsToken, savePilotPassword, savePilotProfile, savePilotSync } from './actions';

const v = vi.hoisted(() => ({ scope: vi.fn(), profile: vi.fn(), password: vi.fn(), token: vi.fn(), sync: vi.fn(), read: vi.fn() }));
vi.mock('./pilot-server', () => ({ verifiedEditableCompanyId: v.scope }));
vi.mock('@/actions/user', () => ({ changeUserPassword: v.password, updateUserProfile: v.profile }));
vi.mock('@/actions/company', () => ({ updateCustomsToken: v.token }));
vi.mock('@/actions/company-settings', () => ({ getSyncSettings: v.read, updateSyncSettings: v.sync }));

beforeEach(() => vi.resetAllMocks());
describe('pilot server actions', () => {
    it('denies stale pilot pages if access changes or expiry passes', async () => {
        v.scope.mockResolvedValue(null);
        const input = new FormData();
        for (const result of await Promise.all([savePilotProfile(input), savePilotPassword(input),
            savePilotCustomsToken(input), readPilotSync(), savePilotSync(input)])) {
            expect(result).toMatchObject({ success: false, error: expect.stringContaining('Пілот завершився') });
        }
        for (const method of [v.profile, v.password, v.token, v.sync, v.read]) expect(method).not.toHaveBeenCalled();
    });

    it('delegates real changes but ignores any company ID supplied by browser data', async () => {
        v.scope.mockResolvedValue('approved-fop');
        const input = new FormData();
        input.set('companyId', 'not-the-approved-company');
        await Promise.all([readPilotSync(), savePilotSync(input), savePilotCustomsToken(input),
            savePilotPassword(input), savePilotProfile(input)]);
        expect(v.read).toHaveBeenCalledWith('approved-fop');
        expect(v.sync).toHaveBeenCalledWith(input, 'approved-fop');
        expect(v.token).toHaveBeenCalledWith(input, 'approved-fop', true);
        expect(v.password).toHaveBeenCalledWith(input);
        expect(v.profile).toHaveBeenCalledWith(input);
    });
});
