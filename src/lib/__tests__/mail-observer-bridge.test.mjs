// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { expect, it } from 'vitest';
import { combinedMailBannerNotice } from '../invitation-mail-banner';

const script = readFileSync(resolve('scripts/apps-script/mail-observer-bridge.js'), 'utf8');
const base = Date.parse('2026-12-09T08:00:00Z');
const minute = 60_000;

function fixture() {
    let now, mailbox, received, options, scans = 0;
    const alerts = [], posts = [], trashed = [];
    let health = null;
    const props = new Map([['MRNODE_MAIL_OBSERVER_KEY', 'a'.repeat(64)], ['MRNODE_MAIL_OBSERVER_TRASH', '1']]);
    const context = createContext({
        Date: class extends Date {
            constructor(...args) { super(...(args.length ? args : [now])); }
            static now() { return now; }
        },
        STATE: 'test-only', CANARY_FROM: 'monitor@example.invalid',
        ALERT: Object.fromEntries(['missing', 'spam', 'unavailable', 'recovered'].map(x => [x, x])),
        console: { log() {}, warn() {} },
        verifyMailboxConnection() { if (mailbox === 'unavailable') throw Error('Gmail unavailable'); },
        sendAlert_(_subject, body) {
            if (options.sendFails) throw Error('Alert send failed');
            alerts.push(body.split(' ')[1]);
        },
        LockService: { getScriptLock: () => ({ tryLock: () => !options.locked, releaseLock() {} }) },
        PropertiesService: { getScriptProperties: () => ({
            getProperty: key => props.get(key), setProperty: (key, value) => props.set(key, value),
        }) },
        UrlFetchApp: { fetch(_url, request) {
            const { mailbox } = JSON.parse(request.payload);
            posts.push(mailbox);
            if ((options.http ?? 200) === 200) health = {
                status: mailbox === 'inbox' ? 'delivered' : 'not-delivered',
                incident: null, observedAt: new Date(now), lastDeliveredAt: null,
            };
            return { getResponseCode: () => options.http ?? 200,
                getContentText: () => JSON.stringify({ saved: true, cleanup: true }) };
        } },
        Gmail: { Users: { Messages: {
            list() {
                scans++;
                return ['inbox', 'spam'].includes(mailbox) ? { messages: [{ id: 'test-probe' }] } : {};
            },
            get: () => ({ internalDate: received, labelIds: [mailbox.toUpperCase()], payload: { headers: [
                { name: 'From', value: 'monitor@example.invalid' },
                { name: 'Subject', value: '[MRNode automatic delivery check] ' + new Date(base + Math.floor((now - base) / (120 * minute)) * 120 * minute).toISOString().slice(0, 13) + 'Z' },
            ] } }),
            trash(_user, id) { trashed.push(id); return { labelIds: ['TRASH'] }; },
        } } },
    });
    runInContext(script, context);
    return { alerts, posts, trashed, scans: () => scans,
        banner: (offset) => combinedMailBannerNotice(null, health, true, new Date(base + offset * minute)),
        step(offset, status, opts = {}) {
        now = base + offset * minute; mailbox = status; options = opts;
        received = base + (Math.floor(offset / 120) * 120 + (opts.deliveryMinute ?? 5)) * minute;
        runInContext('watchMail()', context);
    } };
}

it('publishes healthy mail silently and only trashes it after publication', () => {
    const f = fixture();
    f.step(16, 'inbox', { http: 503 });
    expect(f.trashed).toEqual([]);
    f.step(31, 'inbox');
    f.step(46, 'inbox');
    expect(f.alerts).toEqual([]);
    expect(f.posts).toEqual(['inbox', 'inbox']);
    expect(f.scans()).toBe(1);
    expect(f.trashed).toEqual(['test-probe']);
});

it('sees delayed Inbox delivery before warning without sending a recovery email', () => {
    const f = fixture();
    f.step(16, 'missing');
    f.step(30, 'inbox', { deliveryMinute: 25 });
    expect(f.posts).toEqual([]);
    f.step(31, 'inbox', { deliveryMinute: 25 });
    expect(f.posts).toEqual(['inbox']);
    expect(f.alerts).toEqual([]);
});

it('requires two checks and sends one alert across a continuous outage', () => {
    const f = fixture();
    f.step(16, 'missing');
    f.step(30, 'missing');
    expect(f.posts).toEqual([]);
    expect(f.alerts).toEqual([]);
    f.step(31, 'missing');
    f.step(46, 'missing');
    f.step(136, 'missing');
    f.step(151, 'missing');
    expect(f.posts).toEqual(['missing', 'missing']);
    expect(f.alerts).toEqual(['missing']);
    expect(f.trashed).toEqual([]);
});

it('updates the admin status on recovery in the same slot and alerts once', () => {
    const f = fixture();
    f.step(16, 'missing');
    f.step(31, 'missing');
    f.step(46, 'inbox', { deliveryMinute: 40 });
    f.step(59, 'inbox');
    expect(f.posts).toEqual(['missing', 'inbox']);
    expect(f.alerts).toEqual(['missing', 'recovered']);
});

it('distinguishes temporary Gmail unavailability and recovers within the same slot', () => {
    const f = fixture();
    f.step(16, 'unavailable');
    f.step(31, 'inbox');
    expect(f.posts).toEqual(['unavailable', 'inbox']);
    expect(f.alerts).toEqual(['unavailable', 'recovered']);
});

it('does not count a failed Gmail check as confirmation of non-delivery', () => {
    const f = fixture();
    f.step(16, 'missing');
    f.step(31, 'unavailable');
    f.step(46, 'missing');
    expect(f.posts).toEqual(['unavailable']);
    f.step(61, 'missing');
    f.step(76, 'unavailable');
    expect(f.posts).toEqual(['unavailable', 'missing']);
    expect(f.alerts).toEqual(['unavailable', 'missing']);
});

it('does not confuse spam with non-delivery or trash it', () => {
    const f = fixture();
    f.step(16, 'spam');
    f.step(31, 'spam');
    expect(f.posts).toEqual(['spam']);
    expect(f.alerts).toEqual(['spam']);
    expect(f.trashed).toEqual([]);
});

it('sends an independent alert when the status endpoint fails and does not duplicate it', () => {
    const f = fixture();
    f.step(16, 'missing');
    f.step(31, 'missing', { http: 503 });
    f.step(46, 'missing');
    expect(f.alerts).toEqual(['missing']);
    expect(f.posts).toEqual(['missing', 'missing']);
});

it('retries a failed alert and respects an unavailable trigger lock', () => {
    const f = fixture();
    f.step(16, 'missing', { locked: true });
    expect(f.scans()).toBe(0);
    f.step(17, 'missing');
    f.step(32, 'missing', { sendFails: true });
    expect(f.posts).toEqual(['missing']);
    expect(f.alerts).toEqual([]);
    f.step(47, 'missing');
    expect(f.alerts).toEqual(['missing']);
    expect(f.posts).toEqual(['missing']);
});

it('does not let a first miss at the end of a slot confirm a different probe', () => {
    const f = fixture();
    f.step(59, 'missing');
    f.step(136, 'missing');
    expect(f.posts).toEqual([]);
    f.step(151, 'missing');
    expect(f.posts).toEqual(['missing']);
});

it('rechecks a late first miss across the hour boundary in the same probe slot', () => {
    const f = fixture();
    f.step(55, 'missing');
    f.step(70, 'inbox', { deliveryMinute: 65 });
    expect(f.posts).toEqual(['inbox']);
    expect(f.alerts).toEqual([]);
});

it('shows a Gmail failure even if Gmail cannot send an alert, then clears on recovery', () => {
    const f = fixture();
    f.step(16, 'unavailable', { sendFails: true });
    expect(f.posts).toEqual(['unavailable']);
    f.step(31, 'inbox');
    expect(f.posts).toEqual(['unavailable', 'inbox']);
    expect(f.alerts).toEqual([]);
});

it('does not show a stale warning when the first trigger is before the probe guard', () => {
    const f = fixture();
    f.step(16, 'inbox');
    f.step(135, 'missing'); // 10:15 skips the probe guard.
    f.step(150, 'missing');
    expect(f.posts).toEqual(['inbox']);
    expect(f.banner(162)).toBeNull();
    f.step(165, 'inbox', { deliveryMinute: 33 });
    expect(f.posts).toEqual(['inbox', 'inbox']);
    expect(f.alerts).toEqual([]);
});

it('leaves an extra trigger tick of headroom when a recheck is just under 15 minutes', () => {
    const f = fixture();
    f.step(16, 'inbox');
    f.step(135, 'missing');
    f.step(150, 'missing');
    f.step(164.99, 'inbox', { deliveryMinute: 33 });
    expect(f.posts).toEqual(['inbox']);
    expect(f.banner(179)).toBeNull();
    f.step(180, 'inbox', { deliveryMinute: 33 });
    expect(f.posts).toEqual(['inbox', 'inbox']);
    expect(f.alerts).toEqual([]);
});
