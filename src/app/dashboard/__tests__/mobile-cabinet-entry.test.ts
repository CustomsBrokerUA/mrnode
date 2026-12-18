// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardLayout from '../layout';
import CompaniesPage from '../companies/page';

const { profile, session, pilot } = vi.hoisted(() => ({
    profile: vi.fn(), session: vi.fn(), pilot: vi.fn(),
}));
vi.mock('@/actions/user', () => ({ getUserProfile: profile }));
vi.mock('@/auth', () => ({ auth: session }));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormPilotContext: pilot }));
vi.mock('@/components/admin-invite-mail-banner', () => ({ AdminInviteMailBanner: () => null }));
vi.mock('@/lib/invitation-mail-monitor-access', () => ({ INVITE_MAIL_ADMIN_EMAIL: 'admin@example.invalid', isInviteMailMonitorOperator: vi.fn() }));
vi.mock('../admin/mail-check/actions', () => ({ getInviteMailBanner: vi.fn() }));
vi.mock('@/lib/exchange-rate-sync', () => ({ syncMissingExchangeRates: vi.fn(async () => {}) }));
vi.mock('../layout-client', () => ({ default: () => null }));
vi.mock('../companies/page-client', () => ({ default: () => null }));

describe('mobile cabinet route entry points', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.stubEnv('MRNODE_MOBILE_CABINET_ROLLOUT_ENABLED', '1');
        session.mockResolvedValue({ user: { email: 'member@example.invalid' } });
        pilot.mockResolvedValue({ companyId: 'pilot-company' });
    });
    afterEach(() => { vi.unstubAllEnvs(); });

    it.each([null, 'pilot-company', 'another-company'])('skips the restricted pilot lookup in the released UI for header %s', async (activeCompanyId) => {
        profile.mockResolvedValue({ email: 'member@example.invalid', activeCompanyId });
        // Released mobile routes still render when the unrelated pilot lookup is unavailable.
        pilot.mockRejectedValue(new Error('pilot lookup was not required'));
        const [layout, companies] = await Promise.all([DashboardLayout({ children: null }), CompaniesPage()]);
        expect(layout.props).toMatchObject({ mobileCabinetRollout: true, mobilePilotCompanyId: undefined });
        expect(companies.props).toMatchObject({ mobileCabinetRollout: true, pilotCompanyId: undefined });
        expect(pilot).not.toHaveBeenCalled();
    });

    it('keeps the scoped fallback when the release is disabled', async () => {
        vi.stubEnv('MRNODE_MOBILE_CABINET_ROLLOUT_ENABLED', '0');
        profile.mockResolvedValue({ email: 'member@example.invalid', activeCompanyId: 'pilot-company' });
        const [layout, companies] = await Promise.all([DashboardLayout({ children: null }), CompaniesPage()]);
        expect(layout.props).toMatchObject({ mobileCabinetRollout: false, mobilePilotCompanyId: 'pilot-company' });
        expect(companies.props).toMatchObject({ mobileCabinetRollout: false, pilotCompanyId: 'pilot-company' });
        expect(pilot).toHaveBeenCalledTimes(2);
    });

    const modernModes = [
        'MRNODE_MOBILE_CABINET_ROLLOUT_ENABLED',
        'MRNODE_ARCHIVE_FORM_ROLLOUT_ENABLED',
        'MRNODE_OVERVIEW_ROLLOUT_ENABLED',
        'MRNODE_BACKGROUND_SYNC_ENABLED',
        'MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN',
    ] as const;

    it.each([undefined, ...modernModes])('only hides the header picker with every modern mode enabled (disabled: %s)', async missing => {
        for (const mode of modernModes) vi.stubEnv(mode, mode === missing ? '0' : '1');
        profile.mockResolvedValue({email: 'member@example.invalid', activeCompanyId: 'another-company'});
        const layout = await DashboardLayout({children: null});
        expect(layout.props.showHeaderCompanyPicker).toBe(missing !== undefined);
    });

    it('does not mount the released cabinet without a user profile', async () => {
        profile.mockResolvedValue(null);
        expect((await DashboardLayout({ children: null })).props.mobileCabinetRollout).toBe(false);
        expect(pilot).not.toHaveBeenCalled();
    });
});
