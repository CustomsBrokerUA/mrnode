// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { getBackgroundSyncCompanyWhere, getBackgroundSyncPilotCompanyWhere, getBackgroundSyncStatusCompanyWhere } from '../background-sync-config';
import { getArchiveFormPilotCompanyWhere } from '../archive-form-pilot';

afterEach(() => vi.unstubAllEnvs());
const demoOnlyFilter = { userCompanies: {
    some: { isActive: true, user: { email: 'test@gmail.com' } },
    none: { isActive: true, user: { email: { not: 'test@gmail.com' } } },
} };
const now = new Date('2026-12-10T10:00:00Z');

it('does not infer public rollout from a missing or expired pilot scope', () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN', undefined);
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', '01234567');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', '');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2026-12-10T09:00:00Z');
    expect(getBackgroundSyncCompanyWhere(now)).toBeNull();
    expect(getArchiveFormPilotCompanyWhere(now)).toBeNull();

    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN', '1');
    expect(getBackgroundSyncCompanyWhere(now)).toEqual({
        isActive: true, deletedAt: null, customsToken: { not: null, notIn: [''] }, NOT: demoOnlyFilter,
        syncSettings: { path: ['autoSyncEnabled'], equals: true },
    });
    expect(getBackgroundSyncPilotCompanyWhere(now)).toBeNull();
    expect(getArchiveFormPilotCompanyWhere(now)).toBeNull();

    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    expect(getBackgroundSyncCompanyWhere(now)).toBeNull();
});

it('does not widen the archive view when the background rollout switch is enabled', () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_CODES', '01234567');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_COMPANY_IDS', '');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2026-12-10T11:00:00Z');
    vi.stubEnv('MRNODE_ARCHIVE_FORM_PILOT_DISABLED', undefined);
    expect(getArchiveFormPilotCompanyWhere(now)).toEqual({
        isActive: true, deletedAt: null, OR: [{ edrpou: { in: ['01234567'] } }],
    });
    expect(getBackgroundSyncCompanyWhere(now)?.OR).toBeUndefined();
});

it('makes a connected token sufficient only when the separate mode is explicitly enabled', () => {
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_WITH_TOKEN', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ALL_OPTED_IN', '1');
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_PILOT_UNTIL', '2026-12-10T09:00:00Z');
    expect(getBackgroundSyncCompanyWhere(now)).toEqual({
        isActive: true, deletedAt: null, customsToken: { not: null, notIn: [''] }, NOT: demoOnlyFilter,
    });
    expect(getBackgroundSyncStatusCompanyWhere()).toEqual({ isActive: true, deletedAt: null });
    expect(getArchiveFormPilotCompanyWhere(now)).toBeNull();
    vi.stubEnv('MRNODE_BACKGROUND_SYNC_ENABLED', '0');
    expect(getBackgroundSyncCompanyWhere(now)).toBeNull();
    expect(getBackgroundSyncStatusCompanyWhere()).toBeNull();
});
