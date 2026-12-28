// Replace the existing watchMail handler; keep its trigger, Gmail alert helpers,
// OWNER, CANARY_FROM, STATE, and ALERT. No mail content is sent to MRNode.
function watchMail() {
  // Active-only mode must not wake MRNode via the old scheduled push.
  if (PropertiesService.getScriptProperties().getProperty('MRNODE_MAIL_ACTIVE_ONLY') === '1') return;
  const now = new Date();
  if (now.getUTCMinutes() < 16 || now.getUTCHours() % 2 !== 0) return;
  const hour = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours());
  const slot = new Date(hour).toISOString().slice(0, 13) + 'Z';
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const props = PropertiesService.getScriptProperties();
    let state = JSON.parse(props.getProperty(STATE) || '{}');
    const key = props.getProperty('MRNODE_MAIL_OBSERVER_KEY');
    const cleanupEnabled = props.getProperty('MRNODE_MAIL_OBSERVER_TRASH') === '1';
    if (hour < (state.hour || 0)) return;
    if (hour > (state.hour || 0)) {
      let found;
      try {
        verifyMailboxConnection();
        found = findAutomaticProbe_(hour, slot);
      } catch (_) {
        found = { mailbox: 'unavailable' };
      }
      const prev = state.incident || null;
      const outcome = found.mailbox;
      let incident = prev;
      let notice = null;
      if (outcome === 'inbox') { incident = null; if (prev) notice = 'recovered'; }
      else if (!prev || (prev === 'unavailable' && outcome !== 'unavailable')) { incident = outcome; notice = outcome; }
      if (notice) sendAlert_('MRNode: ' + (notice === 'recovered' ? 'доставку відновлено' : 'перевірка пошти'),
        'MRNode: ' + ALERT[notice] + ' Перевірка ' + slot + '.');
      state = { hour, incident, found, synced: false };
      props.setProperty(STATE, JSON.stringify(state));
      console.log('MRNode canary ' + slot + ': ' + outcome);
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

// Optional deployed Web App (execute as owner). No deployment or permission change
// is performed by this file. Only fixed canary metadata is returned; no mailbox search
// terms, messages, IDs, personal data, or Gmail tokens are supplied to callers.
function doPost(e) {
  const json = v => ContentService.createTextOutput(JSON.stringify(v)).setMimeType(ContentService.MimeType.JSON);
  const fail = () => json({marker:'mrnode-mail-pull-v1', mailbox:'unavailable'});
  try {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('MRNODE_MAIL_ACTIVE_ONLY') !== '1') return fail();
    const key=props.getProperty('MRNODE_MAIL_OBSERVER_KEY');
    const raw=e && e.postData && e.postData.contents;
    if (!raw || raw.length>512 || !/^[a-f0-9]{64}$/.test(key||'')) return fail();
    const input=JSON.parse(raw);
    if (!input || typeof input!=='object' || Array.isArray(input) || !/^[a-f0-9]{64}$/.test(input.key||'')) return fail();
    let mismatch=0; for(let i=0;i<64;i++) mismatch |= key.charCodeAt(i)^input.key.charCodeAt(i);
    if(mismatch!==0)return fail();
    const fields=Object.keys(input).sort().join(',');
    if(fields==='key,request'&&input.request==='ready'){
      // Verify only the configured owner mailbox identity (Gmail profile), not messages.
      verifyMailboxConnection();
      return json({marker:'mrnode-mail-ready-v1',ready:true});
    }
    if(fields!=='acceptedAt,key,slot,startedAt'||!/^\d{4}-\d{2}-\d{2}T\d{2}Z$/.test(input.slot||''))return fail();
    const slot=input.slot, hour=Date.parse(slot.slice(0,-1)+':00:00.000Z');
    const started=Date.parse(input.startedAt), accepted=Date.parse(input.acceptedAt), now=Date.now();
    if(!Number.isFinite(hour)||new Date(hour).toISOString().slice(0,13)+'Z'!==slot||
       !Number.isFinite(started)||!Number.isFinite(accepted)||started<hour||started>=hour+2*3600000||
       accepted<started||now-accepted<10*60000||now-accepted>=2*3600000) return fail();
    verifyMailboxConnection();
    const found=findAutomaticProbe_(hour,slot);
    if(found.receivedAt && (Date.parse(found.receivedAt)<started || Date.parse(found.receivedAt)>now))return fail();
    const result={marker:'mrnode-mail-pull-v1',slot,mailbox:found.mailbox};
    if(found.mailbox==='inbox'||found.mailbox==='spam')result.receivedAt=found.receivedAt;
    return json(result);
  } catch (_) { return fail(); }
}
