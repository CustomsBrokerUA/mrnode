// @vitest-environment node
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardPage from '../page';
import PilotOverview from '../overview/pilot-overview';
import ClassicDashboard from '../page-client';

const getOverview = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/actions/pilot-overview', () => ({ getPilotOverview: getOverview }));
vi.mock('@/actions/analytics', () => ({ getDashboardAnalytics: async () => ({}) }));
vi.mock('@/auth', () => ({ auth: async () => ({ user: { id: 'fixture-user', activeCompanyId: 'fixture-company' } }) }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/archive-form-pilot-access', () => ({ getArchiveFormPilotContext: async () => null }));
vi.mock('../page-client', () => ({ default: () => null }));
vi.mock('../overview/pilot-overview', () => ({ default: () => null }));
vi.mock('../loading', () => ({ default: () => null }));

async function resolveDashboardEntry(view?: string) {
    // Next still passes route props for legacy bookmarks even though the page ignores them.
    const page = Reflect.apply(DashboardPage, undefined, [{ searchParams: Promise.resolve({ view }) }]) as ReactElement;
    type Child = { type: (props: object) => Promise<ReactElement>; props: object };
    const child = (page as ReactElement<{ children: Child }>).props.children;
    return child.type(child.props);
}

describe('dashboard overview route entry', () => {
    beforeEach(() => {
        getOverview.mockReset();
        getOverview.mockResolvedValue({ companyId: 'fixture-company' });
    });

    it('renders the overview when available', async () => {
        const result = await resolveDashboardEntry();
        expect(result.type).toBe(PilotOverview);
        expect(result.key).toBe('fixture-company');
    });

    it('does not expose the old dashboard through a legacy view parameter', async () => {
        expect((await resolveDashboardEntry('classic')).type).toBe(PilotOverview);
        expect(getOverview).toHaveBeenCalledOnce();
    });

    it('falls back to the classic dashboard when the overview is unavailable', async () => {
        getOverview.mockResolvedValue(null);
        expect((await resolveDashboardEntry()).type).toBe(ClassicDashboard);
    });

    it('falls back to the classic dashboard if the overview cannot load', async () => {
        getOverview.mockRejectedValue(new Error('fixture read failure'));
        expect((await resolveDashboardEntry()).type).toBe(ClassicDashboard);
    });
});
