// Replace the existing watchMail handler; keep its trigger, Gmail alert helpers,
// OWNER, CANARY_FROM, STATE, and ALERT. No mail content is sent to MRNode.
const MAILBOX_RECHECK_MS_ = 15 * 60 * 1000;

function watchMail() {
  const now = new Date();
  const hourOfDay = now.getUTCHours();
  if (hourOfDay % 2 === 0 && now.getUTCMinutes() < 16) return;
  // The matching even-hour slot stays eligible until the next probe slot.
  const hour = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourOfDay - hourOfDay % 2);
  const slot = new Date(hour).toISOString().slice(0, 13) + 'Z';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    let state = JSON.parse(props.getProperty(STATE) || '{}');
    const key = props.getProperty('MRNODE_MAIL_OBSERVER_KEY');
    const cleanupEnabled = props.getProperty('MRNODE_MAIL_OBSERVER_TRASH') === '1';
    if (hour < (state.hour || 0)) return;
    if (hour > (state.hour || 0)) state = { hour, incident: state.incident || null, pendingNotice: state.pendingNotice };
    if (state.found?.mailbox !== 'inbox' &&
        now.getTime() - (state.checkedAt || 0) >= MAILBOX_RECHECK_MS_) {
      let found;
      try {
        verifyMailboxConnection();
        found = findAutomaticProbe_(hour, slot);
      } catch (_) {
        found = { mailbox: 'unavailable' };
      }
      const outcome = found.mailbox;
      const confirmed = state.found?.mailbox;
      const checkedAt = now.getTime();
      if (outcome === 'missing' && confirmed !== 'missing' && !state.missingAt) {
        // A negative search is provisional. Wait for a second successful search.
        state = { ...state, checkedAt, missingAt: checkedAt };
        console.log('MRNode canary ' + slot + ': awaiting recheck');
      } else if (outcome === 'unavailable' && (confirmed === 'spam' || confirmed === 'missing')) {
        // A temporary Gmail failure must not overwrite the confirmed result.
        state = { ...state, checkedAt, missingAt: null };
      } else {
        const prev = state.incident || null;
        let incident = prev;
        let notice = null;
        if (outcome === 'inbox') {
          incident = null;
          if (prev) notice = 'recovered';
        } else if (!prev || (prev === 'unavailable' && outcome !== 'unavailable')) {
          incident = outcome;
          notice = outcome;
        }
        const pendingNotice = notice === 'recovered' && state.pendingNotice?.kind === prev
          ? null // Do not send a recovery notice for a failure that was never notified.
          : notice ? { kind: notice, slot } : state.pendingNotice;
        const unchanged = outcome === confirmed && found.receivedAt === state.found?.receivedAt;
        state = { ...state, checkedAt, missingAt: null, incident, found, pendingNotice, synced: unchanged && state.synced };
        console.log('MRNode canary ' + slot + ': ' + outcome);
      }
      props.setProperty(STATE, JSON.stringify(state));
    }

    if (state.pendingNotice) {
      const notice = state.pendingNotice;
      try {
        sendAlert_('MRNode: ' + (notice.kind === 'recovered' ? 'доставку відновлено' : 'перевірка пошти'),
          'MRNode: ' + ALERT[notice.kind] + ' Перевірка ' + notice.slot + '.');
        state.pendingNotice = null;
        props.setProperty(STATE, JSON.stringify(state));
      } catch (_) {
        // A Gmail send error must not prevent reporting mailbox status to MRNode.
        console.warn('MRNode: alert not confirmed');
      }
    }
    if (!/^[a-f0-9]{64}$/.test(key || '') || !state.found) return;
    const found = state.found;
    if (!state.synced) {
      let consent = null;
      try {
        const response = UrlFetchApp.fetch('https://mrnode.onrender.com/api/internal/mail-health', {
          method: 'post', contentType: 'application/json',
          headers: { Authorization: 'Bearer ' + key },
          payload: JSON.stringify({ slot, mailbox: found.mailbox, receivedAt: found.receivedAt }),
          followRedirects: false, muteHttpExceptions: true,
        });
        if (response.getResponseCode() === 200) consent = JSON.parse(response.getContentText());
      } catch (_) {
        // Never log the URL fetch exception: it may include request details.
      }
      if (!consent || consent.saved !== true) { console.warn('MRNode: health update not confirmed'); return; }
      state.synced = true;
      state.cleanup = consent.cleanup === true && found.mailbox === 'inbox';
      props.setProperty(STATE, JSON.stringify(state));
    }
    if (cleanupEnabled && state.cleanup && !state.trashed && found.id) {
      try {
        verifyMailboxConnection();
        const message = probeMetadata_(found.id, hour, slot);
        if (!message || message.receivedAt !== found.receivedAt) return;
        // A failed response can be retried safely, including a crash after trashing.
        if (!message.labels.includes('TRASH')) {
          if (!message.labels.includes('INBOX') || message.labels.includes('SPAM')) return;
          const moved = Gmail.Users.Messages.trash('me', found.id);
          if (!moved || !Array.isArray(moved.labelIds) || !moved.labelIds.includes('TRASH')) return;
        }
        state.trashed = true;
        props.setProperty(STATE, JSON.stringify(state));
        console.log('MRNode: verified canary moved to Trash');
      } catch (_) {
        console.warn('MRNode: canary cleanup not confirmed');
      }
    }
  } finally { lock.releaseLock(); }
}

function probeMetadata_(id, hour, slot) {
  const m = Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['From', 'Subject'] });
  const fields = m.payload && m.payload.headers;
  const ts = Number(m.internalDate);
  if (!Array.isArray(fields) || !Array.isArray(m.labelIds) || !Number.isFinite(ts)) throw Error('Incomplete Gmail metadata');
  const h = key => (fields.find(x => x.name.toLowerCase() === key) || {}).value || '';
  const from = h('from');
  const sender = (from.match(/<([^<>]+)>\s*$/) || [null, from])[1].trim().toLowerCase();
  if (sender !== CANARY_FROM || h('subject') !== '[MRNode automatic delivery check] ' + slot ||
      ts < hour || ts > Date.now()) return null;
  return { id, labels: m.labelIds, receivedAt: new Date(ts).toISOString() };
}

function findAutomaticProbe_(hour, slot) {
  const query = 'from:' + CANARY_FROM + ' subject:"MRNode automatic delivery check" after:' + (hour / 1000 - 1);
  const result = Gmail.Users.Messages.list('me', { q: query, includeSpamTrash: true, maxResults: 20 });
  let spam;
  for (const candidate of result.messages || []) {
    const probe = probeMetadata_(candidate.id, hour, slot);
    if (!probe || probe.labels.includes('TRASH') || probe.labels.includes('SENT') || probe.labels.includes('DRAFT')) continue;
    if (probe.labels.includes('SPAM')) spam = { mailbox: 'spam', receivedAt: probe.receivedAt };
    else if (probe.labels.includes('INBOX')) return { mailbox: 'inbox', id: candidate.id, receivedAt: probe.receivedAt };
  }
  if (result.nextPageToken) return { mailbox: 'unavailable' };
  return spam || { mailbox: 'missing' };
}
