// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: vi.fn(), findUnique: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/db', () => ({ db: { user: { findUnique: mocks.findUnique } } }));
import { INVITE_MAIL_ADMIN_EMAIL as email, isInviteMailMonitorOperator } from '@/lib/invitation-mail-monitor-access';

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('mail check admin identity', () => {
    it('honors the existing administrator identity even if legacy role is BROKER', async () => {
        vi.stubEnv('MRNODE_INVITE_MONITOR_OPERATOR_ID', 'admin-id');
        mocks.auth.mockResolvedValue({ user: { id: 'admin-id', email } });
        mocks.findUnique.mockResolvedValue({ email, role: 'BROKER' });
        expect(await isInviteMailMonitorOperator()).toBe(true);
    });
    it('requires both fixed address and exact configured id', async () => {
        vi.stubEnv('MRNODE_INVITE_MONITOR_OPERATOR_ID', 'admin-id');
        mocks.auth.mockResolvedValue({ user: { id: 'wrong-id', email } });
        expect(await isInviteMailMonitorOperator()).toBe(false);
        mocks.auth.mockResolvedValue({ user: { id: 'admin-id', email: 'someone@example.invalid' } });
        expect(await isInviteMailMonitorOperator()).toBe(false);
        expect(mocks.findUnique).not.toHaveBeenCalled();
    });
    it('still rejects a deleted or missing account', async () => {
        vi.stubEnv('MRNODE_INVITE_MONITOR_OPERATOR_ID', 'admin-id');
        mocks.auth.mockResolvedValue({ user: { id: 'admin-id', email } });
        mocks.findUnique.mockResolvedValue(null);
        expect(await isInviteMailMonitorOperator()).toBe(false);
    });
});
