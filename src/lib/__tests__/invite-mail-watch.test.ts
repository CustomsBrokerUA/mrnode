// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { decideWatch, readGmailProbe, runWatch, sendGmailAlert, verifyGmailAccount, watchSlot } from '../../../scripts/watch-invite-mail.mjs';

const now = Date.parse('2026-12-08T10:16:00Z');
const slot = watchSlot(now, 2)!;
const sender = 'codes@example.invalid';

it('does not check before grace or on the wrong hour', () => {
    expect(watchSlot(now - 60_000, 2)).toBeNull();
    expect(watchSlot(now + 3_600_000, 2)).toBeNull();
    expect(watchSlot(now + 3_600_000, 1)).not.toBeNull();
});

it('finds the exact canary by metadata and does not use earlier or manual mail', async () => {
    const result = (subject: string, labels: string[]) => ({
        internalDate: String(slot.started + 20_000), labelIds: labels,
        payload: { headers: [{ name: 'From', value: `MRNode <${sender}>` }, { name: 'Subject', value: subject }] },
    });
    const fetch = vi.fn()
        .mockResolvedValueOnce(Response.json({ messages: [{ id: 'manual' }, { id: 'match' }] }))
        .mockResolvedValueOnce(Response.json(result('[MRNode delivery check] 2026-12-08T10Z', ['INBOX'])))
        .mockResolvedValueOnce(Response.json(result(slot.subject, ['SPAM'])));
    expect(await readGmailProbe(fetch, 'token', sender, slot, now)).toBe('spam');
    expect(fetch.mock.calls[0][0]).toContain('includeSpamTrash=true');
    expect(fetch.mock.calls.slice(1).every(([url]) => url.includes('format=metadata'))).toBe(true);
});

it('deduplicates continuous failure and sends one recovery', () => {
    const first = decideWatch({}, slot, 'missing');
    expect(first.notice).toBe('missing');
    expect(decideWatch(first.state, slot, 'inbox').notice).toBeNull();
    const next = { ...slot, started: slot.started + 7_200_000 };
    const still = decideWatch(first.state, next, 'spam');
    expect(still.notice).toBeNull();
    const recover = decideWatch(still.state, { ...next, started: next.started + 7_200_000 }, 'inbox');
    expect(recover.notice).toBe('recovered');
    expect(recover.state.incident).toBeNull();
});

it('reports an unavailable check separately, and keeps it retryable if chat delivery fails', async () => {
    const save = vi.fn();
    const notify = vi.fn().mockRejectedValueOnce(new Error('chat unavailable')).mockResolvedValueOnce(undefined);
    const params = { now, cadence: 2, previous: {}, check: vi.fn().mockRejectedValue(new Error('cannot reach Gmail')), notify, save };
    await expect(runWatch(params)).rejects.toThrow('chat unavailable');
    expect(save).not.toHaveBeenCalled();
    await runWatch(params);
    expect(notify).toHaveBeenLastCalledWith('mailbox-unavailable', slot);
    expect(save).toHaveBeenCalledWith({ lastSlot: slot.started, incident: 'mailbox-unavailable' });
});

it('verifies the Google account and sends an alert via Gmail without contacting Resend', async () => {
    const account = 'owner@example.invalid';
    const fetch = vi.fn()
        .mockResolvedValueOnce(Response.json({ emailAddress: account }))
        .mockResolvedValueOnce(Response.json({ id: 'sent' }));
    await verifyGmailAccount(fetch, 'token', account);
    await sendGmailAlert(fetch, 'token', account, 'missing', slot);
    expect(fetch.mock.calls[0][0]).toBe('https://gmail.googleapis.com/gmail/v1/users/me/profile');
    const [url, options] = fetch.mock.calls[1];
    expect(url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    const mime = Buffer.from(JSON.parse(String(options.body)).raw, 'base64url').toString();
    const [headers, body] = mime.split('\r\n\r\n');
    expect(headers).toContain('From: ' + account);
    expect(headers).toContain('To: ' + account);
    expect(Buffer.from(body, 'base64').toString()).toContain('Причина ще не підтверджена.');
});

it('rejects a mismatched Gmail account and invalid destination headers', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ emailAddress: 'different@example.invalid' }));
    await expect(verifyGmailAccount(fetch, 'token', 'owner@example.invalid')).rejects.toThrow('Unexpected Gmail account');
    await expect(sendGmailAlert(fetch, 'token', 'owner@example.invalid\r\nBcc: someone@example.invalid', 'missing', slot)).rejects.toThrow('Invalid alert');
    expect(fetch).toHaveBeenCalledTimes(1);
});
