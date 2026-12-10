// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { projectCompanyCustomsStatus } from '../company-customs-status';
import { readCompanyCustomsStatuses } from '../read-company-customs-status';

const findMany = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ db: { company: { findMany } } }));
beforeEach(() => findMany.mockReset());

const latestManual = new Date('2026-12-10T04:37:00Z');
const latestBackground = new Date('2026-12-10T04:40:00Z');
const fixture = (id: string, extras: Record<string, unknown> = {}) => ({
    id,
    isActive: true,
    customsToken: 'fixture-ciphertext',
    backgroundSync: null,
    backgroundSyncActivities: [{ checkedAt: latestBackground }],
    syncHistory: [{ createdAt: latestManual }],
    ...extras,
});

it('separately projects configuration and time, without assuming a valid or expired credential', () => {
    const statuses = [
        { hasToken: false, isActive: true, backgroundAccessBlocked: true },
        { hasToken: true, isActive: true, backgroundAccessBlocked: false },
        { hasToken: true, isActive: false, backgroundAccessBlocked: false },
    ].map(projectCompanyCustomsStatus);
    expect(statuses).toEqual([
        { state: 'not-configured', lastSuccessfulAt: null },
        { state: 'configured', lastSuccessfulAt: null },
        { state: 'inactive', lastSuccessfulAt: null },
    ]);
});

it('requires active membership, uses confirmed list history and never returns credential data', async () => {
    const credentialVersion = createHash('sha256').update('fixture-ciphertext').digest('hex');
    findMany.mockResolvedValue([
        fixture('active', { backgroundSync: { blockedReason: 'CUSTOMS_ACCESS', credentialVersion } }),
        fixture('replaced', { backgroundSync: { blockedReason: 'CUSTOMS_ACCESS', credentialVersion: 'old' }, backgroundSyncActivities: [] }),
        fixture('blank', { customsToken: null, backgroundSyncActivities: [], syncHistory: [] }),
    ]);
    const rows = await readCompanyCustomsStatuses('fixture-user', ['active', 'replaced', 'blank']);
    expect(findMany).toHaveBeenCalledOnce();
    expect(findMany.mock.calls[0][0]).toMatchObject({
        where: {
            id: { in: ['active', 'replaced', 'blank'] },
            deletedAt: null,
            userCompanies: { some: { userId: 'fixture-user', isActive: true } },
        },
        select: {
            backgroundSyncActivities: { take: 1, select: { checkedAt: true } },
            syncHistory: { where: { type: '60.1', status: 'success', errorsCount: 0 }, take: 1, select: { createdAt: true } },
        },
    });
    expect(Object.fromEntries(rows)).toEqual({
        active: { state: 'attention', lastSuccessfulAt: latestBackground.toISOString() },
        replaced: { state: 'configured', lastSuccessfulAt: latestManual.toISOString() },
        blank: { state: 'not-configured', lastSuccessfulAt: null },
    });
});

it('does not retrieve company data when there are no authorized IDs', async () => {
    expect(await readCompanyCustomsStatuses('fixture-user', [])).toEqual(new Map());
    expect(findMany).not.toHaveBeenCalled();
});
