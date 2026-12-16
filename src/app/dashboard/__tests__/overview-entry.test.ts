// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardPage from '../page';
import PilotOverview from '../overview/pilot-overview';
import ClassicDashboard from '../page-client';
import { AccountSecurityNotice } from '@/components/settings/account-security-notice';

const { getOverview, getNotice } = vi.hoisted(() => ({ getOverview: vi.fn(), getNotice: vi.fn() }));
vi.mock('@/components/settings/account-security-notice', () => ({ AccountSecurityNotice: getNotice }));
vi.mock('server-only', () => ({}));
vi.mock('@/actions/pilot-overview', () => ({ getPilotOverview: getOverview }));
vi.mock('@/actions/analytics', () => ({ getDashboardAnalytics: async () => ({}) }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'fixture-user', activeCompanyId: 'fixture-company' } }) }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormPilotContext: async () => null }));
vi.mock('../page-client', () => ({ default: () => null }));
vi.mock('../overview/pilot-overview', () => ({ default: () => null }));
vi.mock('../loading', () => ({ default: () => null }));

function dashboardSlots(view?: string) {
    // Next still passes route props for legacy bookmarks even though the page ignores them.
    const page = Reflect.apply(DashboardPage, undefined, [{ searchParams: Promise.resolve({ view }) }]) as ReactElement;
    type Child = { type: (props: object) => Promise<ReactElement | null>; props: object };
    return (page as ReactElement<{ children: ReactElement<{ children: Child }>[] }>).props.children
        .map(boundary => boundary.props.children);
}
async function resolveDashboardEntry(view?: string) {
    const [, child] = dashboardSlots(view);
    return child.type(child.props);
}

describe('dashboard overview route entry', () => {
    beforeEach(() => {
        getNotice.mockReset();
        getNotice.mockResolvedValue(null);
        getOverview.mockReset();
        vi.stubEnv('MRNODE_OVERVIEW_ROLLOUT_ENABLED', '0');
        getOverview.mockResolvedValue({ contextId: 'fixture-company' });
    });

    it('renders the advice in its own slot before the overview and does not show an ineligible notice', async () => {
        const [notice, content] = dashboardSlots();
        expect(notice.type).toBe(AccountSecurityNotice);
        expect(await notice.type(notice.props)).toBeNull();
        expect((await content.type(content.props))?.type).toBe(PilotOverview);
        const eligible = { type: 'aside' };
        getNotice.mockResolvedValue(eligible);
        expect(await notice.type(notice.props)).toBe(eligible);
    });

    it('renders the overview when available', async () => {
        const result = await resolveDashboardEntry();
        expect(result?.type).toBe(PilotOverview);
        expect(result?.key).toBe('fixture-company');
    });

    it('does not expose the old dashboard through a legacy view parameter', async () => {
        expect((await resolveDashboardEntry('classic'))?.type).toBe(PilotOverview);
        expect(getOverview).toHaveBeenCalledOnce();
    });

    it('does not silently switch to the header company when the released overview errors', async () => {
        vi.stubEnv('MRNODE_OVERVIEW_ROLLOUT_ENABLED', '1');
        getOverview.mockRejectedValue(new Error('fixture read failure'));
        expect((await resolveDashboardEntry())?.type).toBe('section');
    });

    it('falls back to the classic dashboard when the overview is unavailable', async () => {
        getOverview.mockResolvedValue(null);
        expect((await resolveDashboardEntry())?.type).toBe(ClassicDashboard);
    });

    it('falls back to the classic dashboard if the overview cannot load', async () => {
        getOverview.mockRejectedValue(new Error('fixture read failure'));
        expect((await resolveDashboardEntry())?.type).toBe(ClassicDashboard);
    });
});
