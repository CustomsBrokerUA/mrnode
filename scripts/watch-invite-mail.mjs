// Run from a non-AI scheduler. No inbox bodies or login codes are read.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const PREFIX = '[MRNode automatic delivery check] ';
const INCIDENTS = new Set(['missing', 'spam', 'mailbox-unavailable']);

export function watchSlot(now, cadence) {
    if (![1, 2].includes(cadence)) throw Error('Invalid cadence');
    const hour = new Date(now);
    if (!Number.isFinite(hour.getTime()) || hour.getUTCMinutes() < 16 || hour.getUTCHours() % cadence !== 0) return null;
    hour.setUTCMinutes(0, 0, 0);
    return { subject: PREFIX + hour.toISOString().slice(0, 13) + 'Z', started: hour.getTime() };
}

export function decideWatch(previous, slot, outcome) {
    if (slot.started <= (previous.lastSlot ?? -1)) return { state: previous, notice: null };
    if (outcome !== 'inbox' && !INCIDENTS.has(outcome)) throw Error('Invalid mailbox outcome');
    const state = { lastSlot: slot.started, incident: previous.incident ?? null };
    if (outcome === 'inbox') {
        state.incident = null;
        return { state, notice: previous.incident ? 'recovered' : null };
    }
    // An inability to inspect Gmail is not evidence that delivery stopped.
    if (state.incident && !(state.incident === 'mailbox-unavailable' && outcome !== 'mailbox-unavailable')) {
        return { state, notice: null };
    }
    state.incident = outcome;
    return { state, notice: outcome };
}

async function json(fetcher, url, init) {
    const r = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(8_000) });
    if (!r.ok) throw Error('Remote check failed');
    return r.json();
}

const header = (headers, name) => headers.find(h => h.name?.toLowerCase() === name)?.value ?? '';
function senderAddress(value) {
    return (value.match(/<([^<>]+)>\s*$/)?.[1] ?? value).trim().toLowerCase();
}

export async function readGmailProbe(fetcher, token, sender, slot, now) {
    if (!/^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(sender)) throw Error('Invalid probe sender');
    const headers = { Authorization: `Bearer ${token}` };
    const root = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
    const query = new URLSearchParams({
        q: `from:${sender} subject:"MRNode automatic delivery check" after:${Math.floor(slot.started / 1000)}`,
        maxResults: '8',
        includeSpamTrash: 'true',
    });
    const list = await json(fetcher, `${root}?${query}`, { headers });
    if (!list || typeof list !== 'object' || (list.messages !== undefined && !Array.isArray(list.messages))) {
        throw Error('Unexpected Gmail search result');
    }
    let spam = false;
    for (const item of list.messages ?? []) {
        if (typeof item.id !== 'string' || item.id.length === 0) throw Error('Unexpected Gmail metadata');
        const format = new URLSearchParams({ format: 'metadata' });
        format.append('metadataHeaders', 'From');
        format.append('metadataHeaders', 'Subject');
        const message = await json(fetcher, `${root}/${encodeURIComponent(item.id)}?${format}`, { headers });
        const fields = message?.payload?.headers;
        const labels = message?.labelIds;
        const received = Number(message?.internalDate);
        if (!Array.isArray(fields) || !Array.isArray(labels) || !Number.isFinite(received)) throw Error('Incomplete Gmail metadata');
        if (header(fields, 'subject') !== slot.subject
            || senderAddress(header(fields, 'from')) !== sender.toLowerCase()
            || received < slot.started || received > now || labels.includes('TRASH')) continue;
        if (labels.includes('SPAM')) spam = true;
        else if (labels.includes('INBOX')) return 'inbox';
    }
    if (list.nextPageToken) throw Error('Gmail search not fully examined');
    return spam ? 'spam' : 'missing';
}

const descriptions = {
    missing: 'контрольний лист не знайдено у Вхідних. Причина ще не підтверджена.',
    spam: 'контрольний лист потрапив у Спам.',
    'mailbox-unavailable': 'не вдалося перевірити Gmail. Це не підтверджує збій Resend.',
    recovered: 'контрольний лист знову у Вхідних.',
};

export async function runWatch({ now, cadence, previous, check, notify, save }) {
    const slot = watchSlot(now, cadence);
    if (!slot || slot.started <= (previous.lastSlot ?? -1)) return;
    let outcome;
    try { outcome = await check(slot); } catch { outcome = 'mailbox-unavailable'; }
    const result = decideWatch(previous, slot, outcome);
    if (result.notice) await notify(result.notice, slot);
    await save(result.state);
}

async function readState(path) {
    try {
        const state = JSON.parse(await readFile(path, 'utf8'));
        if (!Number.isSafeInteger(state.lastSlot) || !(state.incident === null || INCIDENTS.has(state.incident))) {
            throw Error('Invalid monitor state');
        }
        return state;
    } catch (error) {
        if (error?.code === 'ENOENT') return {};
        throw error;
    }
}

async function main(env) {
    const required = ['MAIL_WATCH_STATE', 'MAIL_WATCH_SENDER', 'GMAIL_CLIENT_ID', 'GMAIL_CLIENT_SECRET',
        'GMAIL_REFRESH_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'];
    if (required.some(k => !env[k])) throw Error('Monitor configuration incomplete');
    const path = env.MAIL_WATCH_STATE;
    const now = Date.now();
    await runWatch({
        now, cadence: env.MAIL_WATCH_HOURS === undefined ? 2 : Number(env.MAIL_WATCH_HOURS),
        previous: await readState(path),
        check: async slot => {
            const body = new URLSearchParams({
                client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET,
                refresh_token: env.GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token',
            });
            const auth = await json(fetch, 'https://oauth2.googleapis.com/token', { method: 'POST', body });
            if (typeof auth?.access_token !== 'string' || !auth.access_token) throw Error('Gmail authorization unavailable');
            return readGmailProbe(fetch, auth.access_token, env.MAIL_WATCH_SENDER, slot, Date.now());
        },
        notify: async (notice, slot) => {
            if (!/^\d+:[A-Za-z0-9_-]+$/.test(env.TELEGRAM_BOT_TOKEN) || !/^\d+$/.test(env.TELEGRAM_CHAT_ID)) {
                throw Error('Invalid private Telegram destination');
            }
            const response = await json(fetch, `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: `MRNode: ${descriptions[notice]} Перевірка ${new Date(slot.started).toISOString().slice(0, 16)} UTC.` }),
            });
            if (response.ok !== true) throw Error('Alert not accepted');
        },
        save: async state => {
            const temporary = `${path}.${process.pid}.tmp`;
            await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
            await rename(temporary, path);
        },
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.env).catch(() => {
        // Never print upstream errors (they can contain destination URLs or credentials).
        console.error('MRNode mail monitor did not complete; check configuration or connectivity.');
        process.exitCode = 1;
    });
}
