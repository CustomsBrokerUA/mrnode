// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestPasswordRecovery, resetPasswordFromLink } from '../password-recovery';

const fakes = vi.hoisted(() => ({
    enqueue: vi.fn(),
    issue: vi.fn(),
    consume: vi.fn(),
    link: vi.fn(),
    notify: vi.fn(),
    mailer: vi.fn(),
}));
vi.mock('next/server', () => ({ after: fakes.enqueue }));
vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/password-recovery', () => ({
    issueRecoveryLink: fakes.issue, consumeRecoveryLink: fakes.consume,
}));
vi.mock('@/lib/invitation-email', () => ({
    getPasswordRecoveryMailer: fakes.mailer,
}));

const address = 'pilot-recovery@example.test';
const enable = () => {
    vi.stubEnv('AUTH_SECRET', 'a'.repeat(40));
    vi.stubEnv('MRNODE_PASSWORD_RESET_PILOT_EMAIL', address);
    vi.stubEnv('MRNODE_PASSWORD_RESET_ORIGIN', 'https://app.example.test');
    fakes.mailer.mockReturnValue({ sendLink: fakes.link, sendChanged: fakes.notify });
};
async function finishResponse() {
    const scheduled = fakes.enqueue.mock.calls.map(c => c[0] as () => Promise<void>);
    fakes.enqueue.mockClear();
    for (const task of scheduled) await task();
}

describe('recovery server actions', () => {
    afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

    it('gives an identical immediate reply for enabled, unrelated, and disabled email requests', async () => {
        enable();
        const matching = await requestPasswordRecovery(address);
        expect(await requestPasswordRecovery('other@example.test')).toEqual(matching);
        expect(fakes.issue).not.toHaveBeenCalled();
        await finishResponse();
        expect(fakes.issue).toHaveBeenCalledTimes(1);
        expect(fakes.issue.mock.calls[0][2]).toBe(address);
        vi.stubEnv('MRNODE_PASSWORD_RESET_PILOT_EMAIL', '');
        expect(await requestPasswordRecovery(address)).toEqual(matching);
        await finishResponse();
        expect(fakes.issue).toHaveBeenCalledTimes(1);
        expect((await requestPasswordRecovery('not an email')).ok).toBe(false);
    });

    it('allows ordinary public requests only when explicitly enabled and does not dispatch admin or demo requests', async () => {
        enable();
        vi.stubEnv('MRNODE_PASSWORD_RESET_PILOT_EMAIL', '');
        vi.stubEnv('MRNODE_PASSWORD_RESET_PUBLIC', '1');
        const ordinary = await requestPasswordRecovery('existing@example.test');
        expect(await requestPasswordRecovery('andrii@brokerua.com')).toEqual(ordinary);
        expect(await requestPasswordRecovery('test@gmail.com')).toEqual(ordinary);
        await finishResponse();
        expect(fakes.issue).toHaveBeenCalledTimes(1);
        expect(fakes.issue.mock.calls[0][2]).toBe('existing@example.test');
    });
    it('sends a change notice only after successful redemption', async () => {
        enable();
        const token = 'a'.repeat(43);
        const password = 'replacement';
        fakes.consume.mockResolvedValueOnce({ ok: false });
        expect((await resetPasswordFromLink(token, password, password)).ok).toBe(false);
        expect(fakes.enqueue).not.toHaveBeenCalled();
        fakes.consume.mockResolvedValueOnce({ ok: true, email: address });
        expect(await resetPasswordFromLink(token, password, password)).toEqual({ ok: true });
        expect(fakes.notify).not.toHaveBeenCalled();
        await finishResponse();
        expect(fakes.notify).toHaveBeenCalledWith(address);
    });
});
