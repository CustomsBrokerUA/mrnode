// @vitest-environment node
import { expect, it, vi } from 'vitest';

const { admin, missing, health } = vi.hoisted(() => ({
    admin: vi.fn(), missing: vi.fn(() => { throw Error('not found'); }), health: vi.fn(),
}));
vi.mock('@/lib/admin-company-access', () => ({ currentAccessAdmin: admin }));
vi.mock('next/navigation', () => ({ notFound: missing }));
vi.mock('./background-health', () => ({ BackgroundHealth: health }));
vi.mock('./background-health-data', () => ({ backgroundHealthMaxPage: 250 }));
vi.mock('./page-client', () => ({ default: () => null }));

import Page from './page';

it('does not open diagnostic search without a current administrator', async () => {
    admin.mockResolvedValueOnce(null);
    await expect(Page({ searchParams: Promise.resolve({ backgroundQuery: '0012' }) })).rejects.toThrow('not found');
    expect(health).not.toHaveBeenCalled();
});

it('prepares a bounded results page for a verified administrator', async () => {
    admin.mockResolvedValueOnce({ id: 'synthetic-admin' });
    const result = await Page({ searchParams: Promise.resolve({ background: 'failures', backgroundPage: '999', backgroundQuery: '0012' }) });
    expect(result.props.children.find((child: { type: unknown }) => child.type === health).props).toMatchObject({ page: 250, onlyFailures: true, query: '0012' });
});
