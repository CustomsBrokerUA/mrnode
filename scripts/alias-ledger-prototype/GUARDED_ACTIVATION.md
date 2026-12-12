# Follow-up to the empty-schema release

This separate change supplies the guarded operator action; it does not launch
anything by itself. Do not deploy or execute it until the empty schema,
maintenance guard, exact company/window, current company's owner consent and
separate launch approval are verified. Do not copy tokens or declaration XML
to the console, logs, CI or support messages.

The existing one-company production settings must be armed with the exact
approved window. For the brief operator session only, production requires
`NODE_ENV=production`, `MRNODE_HISTORICAL_ALIAS_OPERATOR=armed`, the deployed
ledger guard, and an independent 32-byte hex secret supplied securely. This
is not a user password or a Customs token. Never print the secret. The
administrator, company and owner are identified explicitly; the command
rechecks the administrator by the same exact account email as admin moderation
and rechecks the current owner role, with the owner/company
rows protected while applying. The generic User.role field does not grant
operator access. A field naming an owner is not proof of
their consent; record that separately before arming.

Use `bash scripts/alias-ledger-prototype/guarded-activation.sh` with:
- `--action=preview`, the exact `--company-id`, `--owner-id`, `--operator-id`,
  and `--expected-pairs` from the fresh approved read-only audit. Preview is
  database read-only and emits only counts, aggregate projections and a
  15-minute review digest.
- `--action=activate` with the same scope, `--review-expires-ms` from that
  preview, and its digest supplied in `MRNODE_HISTORICAL_ALIAS_REVIEW_DIGEST`.
  This action is reserved for an expressly approved launch. Under transaction
  locks it checks the original proof against current records. Both sides of
  the link, the approval row, and the audit record commit together or not at
  all. No declarations, comments, payment data or Customs requests are changed.
- `--action=stop` with the exact company and administrator. No review secret
  is needed. Stop atomically detaches only the approved pilot links and records
  the outcome. Both declarations and any comments remain. If Stop fails, do not
  report closure: check the receipt and repeat the approved command if needed.
- The application checks for expiry or lost owner access at startup and every
  minute independently of Customs synchronization and pilot switches. This
  requires the close migration and the application's migration-owner database
  role (the SQL function is not executable by PUBLIC). Expiry ends visibility
  at the configured time; regular archive mutations resume after cleanup.
  Verify a reason and time in the control row and zero remaining pilot links.
  Repeated errors log only a generic warning and leave protections in force.
  Do not reopen the pilot or clean the ledger with ad hoc SQL.

Verification: fail closed on the wrong company or owner, stale consent window,
changed candidate count or data, or already-existing activation. Integration
tests use PostgreSQL 16 and synthetic declarations only. Release approval of
the empty schema does not authorize this operator action.

## Deployment sequence after #83

The empty tables from #83 are already deployed. Deploy #84 while the pilot and
operator arming remain off. Constituent authorization is not implied by either
merge: require the current company's owner to agree to their personal,
time-limited view, then generate a new read-only preview on the exact scope.
Do not activate from previous aggregate counts or a stale preview. If consent
or the approved count changes, report the mismatch and leave the pilot off.

## Owner preview without archive side effects

Use `/dashboard/archive/duplicate-preview` instead of enabling the operator
pilot when coworkers must retain the normal delete/restore behavior. Configure
`MRNODE_DUPLICATE_PREVIEW_OWNER_ID`, `MRNODE_DUPLICATE_PREVIEW_COMPANY_CODE`,
and `MRNODE_DUPLICATE_PREVIEW_UNTIL` (exact UTC, maximum 48 hours) only after
approval. The page is disabled by default, matches the signed-in owner ID
and rechecks current company membership. It calculates aggregate before/after
counts in a bounded read-only transaction. It neither inserts ledger or
control rows nor shows source XML or declaration identifiers. Expiry closes
access automatically; no cleanup of archive data is needed.
