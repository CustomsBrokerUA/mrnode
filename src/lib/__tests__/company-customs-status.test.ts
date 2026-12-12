// @vitest-environment node
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { projectCompanyCustomsStatus } from '../company-customs-status';
import { readCompanyCustomsStatuses } from '../read-company-customs-status';

const findMany = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ db: { company: { findMany } } }));
beforeEach(() => findMany.mockReset());

const latestBackground = new Date('2026-12-10T04:40:00Z');
const fixture = (id: string, extras: Record<string, unknown> = {}) => ({
    id,
    isActive: true,
    customsToken: 'fixture-ciphertext',
    backgroundSync: null,
    backgroundSyncActivities: [{ checkedAt: latestBackground }],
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
        fixture('blank', { customsToken: null, backgroundSyncActivities: [] }),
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
        },
    });
    expect(findMany.mock.calls[0][0].select).not.toHaveProperty('syncHistory');
    expect(Object.fromEntries(rows)).toEqual({
        active: { state: 'attention', lastSuccessfulAt: latestBackground.toISOString() },
        replaced: { state: 'configured', lastSuccessfulAt: null },
        blank: { state: 'not-configured', lastSuccessfulAt: null },
    });
});

it('does not retrieve company data when there are no authorized IDs', async () => {
    expect(await readCompanyCustomsStatuses('fixture-user', [])).toEqual(new Map());
    expect(findMany).not.toHaveBeenCalled();
});

it('does not treat an unrelated temporary worker block as a rejected token', async () => {
    const credentialVersion = createHash('sha256').update('fixture-ciphertext').digest('hex');
    findMany.mockResolvedValue([fixture('active', { backgroundSync: { blockedReason: 'TEMPORARY', credentialVersion } })]);
    expect(Object.fromEntries(await readCompanyCustomsStatuses('fixture-user', ['active']))).toEqual({
        active: { state: 'configured', lastSuccessfulAt: latestBackground.toISOString() },
    });
});

it('distinguishes a current HTTP denial, replaced token, local error and confirmed access', async () => {
    const credentialVersion = createHash('sha256').update('fixture-ciphertext').digest('hex');
    const denied = { blockedReason: 'CUSTOMS_ACCESS', lastAttemptOrigin: 'http', lastAttemptHttpStatus: 401, credentialVersion };
    findMany.mockResolvedValue([
        fixture('denied', { backgroundSync: denied }),
        fixture('replaced', { backgroundSync: { ...denied, credentialVersion: 'old' } }),
        fixture('local', { backgroundSync: { ...denied, lastAttemptOrigin: 'credentials', lastAttemptHttpStatus: null } }),
        fixture('confirmed', { backgroundSync: { credentialVersion, lastAttemptResult: 'ok' }, updatedAt: new Date(+latestBackground - 1000) }),
        fixture('older', { backgroundSync: { credentialVersion, lastAttemptResult: 'ok' }, updatedAt: new Date(+latestBackground + 1000) }),
    ]);
    const rows = await readCompanyCustomsStatuses('fixture-user', ['denied', 'replaced', 'local', 'confirmed', 'older']);
    expect([...rows].map(([id, value]) => [id, value.state])).toEqual([
        ['denied', 'denied'], ['replaced', 'configured'], ['local', 'attention'],
        ['confirmed', 'confirmed'], ['older', 'configured'],
    ]);
    expect(JSON.stringify([...rows])).not.toContain(credentialVersion);
});

it('attributes the Customs initiator denial only to the current credential', async () => {
    const credentialVersion = createHash('sha256').update('fixture-ciphertext').digest('hex');
    const details = { lastAttemptOrigin: 'http', lastAttemptHttpStatus: 400,
        lastAttemptResult: 'initiator-not-registered', credentialVersion };
    findMany.mockResolvedValue([
        fixture('current', { backgroundSync: details }),
        fixture('replaced', { backgroundSync: { ...details, credentialVersion: 'previous' } }),
        fixture('not-http', { backgroundSync: { ...details, lastAttemptOrigin: 'processing' } }),
    ]);
    expect([...(await readCompanyCustomsStatuses('fixture-user', ['current', 'replaced', 'not-http']))]
        .map(([id, value]) => [id, value.state])).toEqual([
        ['current', 'initiator-not-registered'], ['replaced', 'configured'], ['not-http', 'configured'],
    ]);
});
