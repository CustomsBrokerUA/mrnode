// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { decideWatch, readGmailProbe, runWatch, watchSlot } from '../../../scripts/watch-invite-mail.mjs';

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
