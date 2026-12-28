# Automatic mail delivery check (no AI runs)

- **Sender:** the existing MRNode process uses the same mail transport as verification codes, but sends only to the configured test mailbox. Enable with `MRNODE_INVITE_MONITOR_AUTO_HOURS=2` (or `1`); unset means disabled. No new database migration or Render service is required for the sender. The process must be running in the first five minutes of the matching UTC hour. A stable provider idempotency key suppresses duplicates on process restart; it is different from the manual admin check.
- **Observer:** run `node scripts/watch-invite-mail.mjs` on an always-on host outside the sending path. Use Node 20+, UTC and a persistent private directory for state. Run no earlier than :16 UTC on matching hours; the initial send window and request timeout then leave more than ten minutes for delivery. Safe same-slot retries can be scheduled; once the result is saved subsequent executions do not contact Gmail again for that slot. A missing message is a symptom, not proof that Resend is the cause.
- **Access:** use a Gmail OAuth client for the agreed test mailbox with `gmail.readonly` and `gmail.send` (Gmail metadata-only scope does not support the `q` search). The implementation lists only probe candidates and requests only message metadata, not message bodies. The script verifies the authenticated mailbox and sends alerts only from and to that same owner mailbox through Gmail, never through Resend. Use a secrets store or a private environment file; never paste refresh tokens, client secrets or live email details into a repository. Leave manual admin checks and user authorization unchanged.
- **State:** a continuous outage produces one alert, and a verified new delivery closes it. Monitor unavailability is explicitly distinguished from missing mail; a later confirmed delivery issue can replace the monitor warning. Gmail sending errors leave the slot eligible for retry. A crash after Gmail accepts the send but before saving state can duplicate an alert. A Gmail outage or revoked Gmail access can also block notifications; this design is independent of Resend, not of Gmail. The observer does not update the admin banner; that continues to reflect manual results. The host/scheduler itself needs monitoring if its failure must also alert.
- **Cadence/budget:** 2 hours means at most 12 probe emails/day, 372 in a 31-day month. 1 hour means at most 24/day, 744/month. The probe uses the same mail quota as standard messages.

## Launch checklist

1. Provide `MAIL_WATCH_STATE` (absolute persistent file in a private directory), `MAIL_WATCH_SENDER`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `MAIL_WATCH_ACCOUNT` (the owner Gmail address); optional `MAIL_WATCH_HOURS` defaults to `2`. Keep the server sender and observer cadences aligned.
2. Set up a single observer instance. For example, on a UTC Linux host with cron and flock, run an owner-only wrapper at `16,21,26 0-23/2 * * *`. In the wrapper load the secrets privately and invoke `flock -n /absolute/private/mrnode-mail-watch.lock node /absolute/checkout/scripts/watch-invite-mail.mjs`. Multiple attempts retry a failed Gmail send but successful slots are not rechecked. If using another scheduler, use equivalent locking and a persistent state path.
3. Before observing recurring production slots, verify one automatic test letter and the Gmail alert reaches Inbox, not only Sent, then simulate a failure using a disposable state/observer fixture, without changing the production sender, credentials or client emails. Enable both schedules for an agreed lead time and report the first confirmed cycle. Roll back by unsetting the sender flag and disabling the observer schedule.

## Existing Gmail Apps Script: admin status and optional cleanup

The production Apps Script can keep its current trigger, account check, alert sender,
incident history, and test helpers. Replace only the `watchMail` handler with
`scripts/apps-script/mail-observer-bridge.js` (including its new helpers).
The Node CLI above remains an alternative observer; do not schedule both.

- Set the same freshly generated 32-byte hex `MRNODE_MAIL_OBSERVER_KEY` secret in
  the Render web service and Apps Script project properties. No Gmail credentials
  or email content go to Render. The fixed POST accepts only slot, mailbox result,
  and optional receipt time; the dedicated key grants no account privileges.
- For the existing Apps Script manifest, replace `gmail.readonly` with
  `https://www.googleapis.com/auth/gmail.modify` only when enabling cleanup,
  retain Gmail send and existing trigger scopes, and add
  `https://www.googleapis.com/auth/script.external_request`. The owner may
  need to reauthorize; verify its existing trigger still runs. Never store the
  bridge key in source files, logs, or shared chat.
- Start with `MRNODE_MAIL_OBSERVER_TRASH` unset. Verify a genuine scheduled check
  appears on the admin delivery page. Then set this Apps Script property to `1`.
  Verify the next scheduled canary appears in Trash and the matching admin status
  remains delivered. No historical sweep, no full-thread deletion, no permanent
  deletion, no change to real mail or alerts. If status publication fails, the
  canary stays in the inbox and the script retries within the active slot.
- Rollback: remove the Apps Script cleanup flag immediately, then remove
  the bridge key or restore the previous Apps Script handler if needed.

## Free hosting: request-driven active-only mode (candidate, OFF until approved)

- Use `MRNODE_INVITE_MONITOR_ACTIVE_ONLY=1` with the existing cadence of 1 or 2 hours. The same fixed recipient and provider idempotency key remain. There are no time-based send/observe loops; a visible authenticated non-demo dashboard mount or trusted keyboard/pointer activity may submit an empty same-origin POST, throttled to five minutes per tab. No background keepalive. An already accepted provider submission is persisted even when the request ends.
- The shared row in `InviteMailHealth` claims at most one probe per UTC bucket transactionally; a concurrent or restarted process cannot claim it twice. A later actual user request verifies accepted submissions after ten minutes, bounded to two hours from receipt of acceptance. A slot without confirmed submission is not called missing. Old/unverified and stale receipts are rejected; a result can update only its original state. Admin reuses the existing banner and manual check; no client receives any provider credentials or mailbox result.
- Before activation, obtain explicit approval for the existing Apps Script project's Web App deployment and permission scope. Do not create a new scheduled automation or enable public generic mailbox access. Review deployed code and confirm there is no unrelated `doPost` handler. The minimal pull handler is intended to execute as the already authorized mailbox owner; it accepts only the fixed authenticated canary contract and returns a coarse status and optional timestamp. It does not query Gmail for unsubmitted checks, send Gmail alerts, trash messages, or return message IDs/bodies. Use the existing dedicated strong observer key privately; never grant general email access to MRNode.
- An authorized QA Web App must be tested with invented canaries first; if Workspace disallows this access mode, leave the feature off and keep manual delivery checks. Configure `MRNODE_MAIL_OBSERVER_PULL_URL` as the exact Google script `/macros/s/.../exec` HTTPS URL. The server validates that origin and sends the secret only in the POST body, not in the redirect or user browser. The subsequent GET is limited to the exact HTTPS Google ContentService origin and `/macros/echo` path, with no secret forwarded; verify the actual provider redirect in isolated fake-only QA. No real Gmail or production test is implied by local VM tests.
- Coordinated release: after separate backup/release approval, install the reviewed Apps Script bridge and set its `MRNODE_MAIL_ACTIVE_ONLY=1` property **before** enabling application active-only mode. This immediately makes the existing scheduled handler a no-op (no MRNode requests, alerts, Gmail scans or cleanup). Confirm the pull endpoint is separately authenticated. Then set the exact Render URL and flag, test one active approved canary, verify Gmail result, and verify no scheduled probe/wake while idle. Before a new claim/submission, the server requires a separate authenticated readiness marker from the same endpoint; the bridge checks only the configured owner's Gmail profile, not any message. Invalid/absent/denied readiness or unsafe redirect means no new claim or probe submission. A legacy observer row for the current UTC bucket is not replayed on transition; wait for a new bucket. No new scheduler or always-on service.
- The old scheduled push route returns 404 in active-only mode; an HTTP request itself can still wake Render, so disabling the legacy Apps Script push is mandatory. Rollback should disable active-only sending and the old scheduled sender (unset auto cadence) before any Apps Script change; keep the existing script push disabled so sleeping Render is not awakened by observers. Manual checking remains available. Only restore the original always-on monitoring mode when expressly approved. No production secrets or data were used by local tests.
