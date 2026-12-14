import { describe, expect, it, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { observerAuthorized, parseObserverResult } from '../invite-mail-observer';
import { combinedMailBannerNotice } from '../invitation-mail-banner';

const now = new Date('2026-12-09T04:22:00Z');
const key = 'a'.repeat(64);
const receivedAt = '2026-12-09T04:00:51.000Z';
const slot = '2026-12-09T04Z';
const input = { slot, mailbox: 'inbox', receivedAt };
const state = { status: 'delivered', incident: null, observedAt: now, lastDeliveredAt: new Date(receivedAt) };
const script = readFileSync('scripts/apps-script/mail-observer-bridge.js', 'utf8');

afterEach(() => vi.useRealTimers());

describe('independent mail observer', () => {
    it('requires an exact independently scoped key', () => {
        expect(observerAuthorized('Bearer ' + key, key)).toBe(true);
        expect(observerAuthorized('Bearer ' + 'b'.repeat(64), key)).toBe(false);
        expect(observerAuthorized('Bearer a', 'a')).toBe(false);
        expect(observerAuthorized(null, key)).toBe(false);
    });

    it('validates only due slots and timestamps that belong to a probe', () => {
        expect(parseObserverResult(input, now, 2)?.received?.toISOString()).toBe(receivedAt);
        expect(parseObserverResult({ ...input, email: 'synthetic@example.invalid' }, now, 2)).toBeNull();
        expect(parseObserverResult(input, new Date('2026-12-09T04:15:59Z'), 2)).toBeNull();
        expect(parseObserverResult(input, new Date('2026-12-09T06:00:00Z'), 2)).toBeNull();
        expect(parseObserverResult({ ...input, receivedAt: '2026-12-09T03:59:59Z' }, now, 2)).toBeNull();
        expect(parseObserverResult({ slot, mailbox: 'unavailable' }, now, 2)?.mailbox).toBe('unavailable');
    });

    it('distinguishes monitor problems and ignores stale manual alerts', () => {
        const manual = { ...state, status: 'not-delivered', incident: 'not-delivered', observedAt: new Date('2026-12-09T03:10Z') };
        expect(combinedMailBannerNotice(manual, state, true, now)).toBeNull();
        expect(combinedMailBannerNotice(null, { ...state, status: 'check-unavailable', incident: 'check-unavailable' }, true, now)?.level).toBe('warning');
        expect(combinedMailBannerNotice(null, { ...state, status: 'not-delivered', incident: 'not-delivered' }, true, now)?.level).toBe('alert');
        expect(combinedMailBannerNotice(null, state, true, new Date('2026-12-09T07:00Z'))).toBeNull();
        expect(combinedMailBannerNotice(null, state, true, new Date('2026-12-09T07:18Z'))?.level).toBe('warning');
    });
});

function fixture() {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const props = new Map([['MRNODE_MAIL_OBSERVER_KEY', key], ['MRNODE_MAIL_OBSERVER_TRASH', '1']]);
    const sender = 'codes@example.invalid';
    const message = {
        internalDate: String(Date.parse(receivedAt)),
        labelIds: ['INBOX'],
        payload: { headers: [{ name: 'From', value: 'MRNode <' + sender + '>' },
            { name: 'Subject', value: '[MRNode automatic delivery check] ' + slot }] },
    };
    const response = { getResponseCode: () => 200, getContentText: () => '{"saved":true,"cleanup":true}' };
    const trash = vi.fn(() => { message.labelIds = ['TRASH']; return message; });
    const fetch = vi.fn((_url: string, _data: unknown) => response);
    const list = vi.fn(() => ({ messages: [{ id: 'probe-message' }] }));
    const alert = vi.fn();
    const scope = vm.createContext({
        Date, STATE: 'watch', CANARY_FROM: sender, ALERT: { missing: 'missing', recovered: 'recovered' },
        PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => props.get(k),
            setProperty: (k: string, value: string) => props.set(k, value) }) },
        LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
        verifyMailboxConnection: () => {}, console: { log: () => {}, warn: () => {} },
        sendAlert_: alert, UrlFetchApp: { fetch },
        Gmail: { Users: { Messages: { list, get: () => message, trash } } },
    });
    vm.runInContext(script, scope);
    return { run: () => vm.runInContext('watchMail()', scope), props, message, trash, fetch, list, alert };
}

describe('Gmail Apps Script', () => {
    it('records a verified delivery before trashing only its message, once', () => {
        const f = fixture();
        f.run();
        expect(f.fetch.mock.calls[0]?.[1]).toMatchObject({ payload: JSON.stringify(input), followRedirects: false });
        expect(f.trash).toHaveBeenCalledExactlyOnceWith('me', 'probe-message');
        expect(f.fetch.mock.invocationCallOrder[0]).toBeLessThan(f.trash.mock.invocationCallOrder[0]);
        f.run();
        expect(f.trash).toHaveBeenCalledTimes(1);
        expect(f.fetch).toHaveBeenCalledTimes(1);
        expect(f.alert).not.toHaveBeenCalled();
    });

    it('leaves mail in Inbox and reuses the saved observation when MRNode is unavailable', () => {
        const f = fixture();
        f.fetch.mockReturnValueOnce({ getResponseCode: () => 503, getContentText: () => '' });
        f.run();
        expect(f.trash).not.toHaveBeenCalled();
        f.run();
        expect(f.trash).toHaveBeenCalledTimes(1);
        expect(f.list).toHaveBeenCalledTimes(1);
    });

    it('does not remove a warning, password mail, manual or already-trashed probe', () => {
        for (const subject of ['MRNode: перевірка пошти', 'Відновлення пароля MRNode', '[MRNode delivery check] ' + slot]) {
            const f = fixture();
            f.message.payload.headers[1].value = subject;
            f.run();
            expect(f.trash).not.toHaveBeenCalled();
        }
        const f = fixture();
        f.message.labelIds = ['TRASH'];
        f.run();
        expect(f.trash).not.toHaveBeenCalled();
    });

    it('does not remove mail while rollout is in verify-only mode', () => {
        const f = fixture();
        f.props.delete('MRNODE_MAIL_OBSERVER_TRASH');
        f.run();
        expect(f.fetch).toHaveBeenCalledTimes(1);
        expect(f.trash).not.toHaveBeenCalled();
    });
});
