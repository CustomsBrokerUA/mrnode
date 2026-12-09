// Pure alert policy. It neither sends mail nor reads any mailbox.
const GRACE_MS = 10 * 60 * 1000;
const MAILBOX_RESULTS = new Set(['inbox', 'spam', 'missing', 'unavailable']);
const SUBMISSION_RESULTS = new Set(['accepted', 'rejected', 'unavailable']);

function timestamp(value) {
  return typeof value === 'string' && /^(?:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z)$/.test(value)
    ? Date.parse(value)
    : NaN;
}

function assess(probe) {
  const observed = timestamp(probe.observedAt);
  if (!Number.isFinite(observed) || !SUBMISSION_RESULTS.has(probe.submission)) {
    throw new Error('Invalid mail-probe observation');
  }

  if (probe.submission === 'rejected') return { observed, status: 'provider-rejected' };
  if (probe.submission === 'unavailable') return { observed, status: 'check-unavailable' };

  const accepted = timestamp(probe.acceptedAt);
  const started = probe.startedAt === undefined ? accepted : timestamp(probe.startedAt);
  if (!Number.isFinite(accepted) || !Number.isFinite(started) || started > accepted ||
      accepted > observed || !MAILBOX_RESULTS.has(probe.mailbox)) {
    throw new Error('Accepted probe requires a valid acceptance time and mailbox outcome');
  }

  if (probe.mailbox === 'inbox' || probe.mailbox === 'spam') {
    const received = timestamp(probe.receivedAt);
    if (!Number.isFinite(received) || received < started || received > observed) {
      throw new Error('Mailbox result must belong to the current probe');
    }
    return { observed, status: probe.mailbox === 'inbox' ? 'delivered' : 'spam' };
  }

  if (observed - accepted < GRACE_MS) return { observed, status: 'waiting' };
  return { observed, status: probe.mailbox === 'missing' ? 'not-delivered' : 'check-unavailable' };
}

/** @param {object} probe
 * @param {{ observed?: number, status?: string, incident?: string | null }} prior
 */
export function decideInviteMailHealth(probe, prior = {}) {
  const result = assess(probe);
  if (result.observed <= (prior.observed ?? -1)) {
    return { state: prior, notify: null };
  }

  const state = { observed: result.observed, status: result.status, incident: prior.incident ?? null };
  if (result.status === 'waiting') return { state, notify: null };

  if (result.status === 'delivered') {
    state.incident = null;
    return { state, notify: prior.incident ? { type: 'recovery', prior: prior.incident } : null };
  }

  // A provider/inbox incident is stronger than an inability to run the check.
  // Do not send repeated alerts for one continuous incident.
  const isUpgrade = prior.incident === 'check-unavailable' && result.status !== 'check-unavailable';
  if (prior.incident && !isUpgrade) return { state, notify: null };
  state.incident = result.status;
  return { state, notify: { type: 'incident', reason: result.status } };
}
