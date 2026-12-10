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
    const page = await DashboardPage({ searchParams: Promise.resolve({ view }) });
    type Child = { type: (props: { classic: boolean }) => Promise<ReactElement>; props: { classic: boolean } };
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

    it('skips the overview read for the classic route', async () => {
        expect((await resolveDashboardEntry('classic')).type).toBe(ClassicDashboard);
        expect(getOverview).not.toHaveBeenCalled();
    });

    it('falls back to the classic dashboard when the overview is unavailable', async () => {
        getOverview.mockResolvedValue(null);
        expect((await resolveDashboardEntry()).type).toBe(ClassicDashboard);
    });
});
