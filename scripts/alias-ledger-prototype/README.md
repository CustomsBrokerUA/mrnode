# Historical declaration aliases: inert PostgreSQL prototype

No production migration or application code reads this ledger. Do not run the SQL against production. It is a proof that both declarations can stay intact while a short copy points to one canonical declaration in the same company. Constraints disallow self-links, chains, cross-company links and mutation/removal of a linked declaration. Nine rejection cases plus an explicit rollback were exercised on a disposable PostgreSQL cluster: six declarations and four original ledger rows remain after rolling back the transaction.

Before adding a real migration or inserting links:
1. Decide and test behavior for deletion by period and owner account/sole-company deletion. In a single company-scoped transaction, either keep the group intact and show a clear refusal, or apply a separately approved group-aware action. Never report success after deleting only part of a linked group.
2. Add a reversible, default-off read path. Apply aliases before filtering and aggregation consistently in Archive, Overview, payments, and Excel. Old links, PDF, and comments must re-check present access to both records and never follow a link across companies. Re-check queue and removal markers before using a proposed pair.
3. Reconcile an authorized backup in a disposable database: two calendar lenses, mixed companies, pagination, old links, exports, payments, PDF, comments, deletions and queue. Use only aggregate evidence in the report. Review changed values and the exact scope before activating. Initial candidate policy excludes ambiguous data, pending work, and conflicting markers. Account-wide archival conservation and the action authorization are separate from proof of pair identity.

## Concrete mismatch found before release

- `deleteDeclarationsAndRemember` already uses a company lock and a single transaction. It needs an early alias-group check after selection/count validation, before creating any restore markers, dropping queue records or deleting a row. If a group intersects a chosen date range only partly, do not silently widen the selection.
- `deleteAccount` currently loops over sole-owned companies outside a single transaction. A restrictive alias in a later company could otherwise fail after an earlier company is already deleted. Before enabling aliases, verify all affected companies and groups in an atomic transaction under ordered company locks; add a test with two sole-owned companies that fails on the second and proves the first and the account are intact. A normal account-only deletion and co-owned-company preservation must remain unchanged.

## Required behavior for a linked pair

| Action | Required outcome |
| --- | --- |
| Archive search, stats, dashboard, payments, Excel | Apply the approved same-company map before date and other filters. Use the canonical version's data. Do not collapse coincidentally identical codes across companies. |
| Old detail, PDF or comment reference | Resolve only within the original company and after current access is checked. Never add or remove comments just by resolving a link. |
| Delete by date, single selection, or limited batch | If a selection intersects but does not wholly include an alias group, refuse before writing trash, queue, or declaration records; never widen the period implicitly. |
| Delete an entire company or an account with archive deletion | Preview counts for the actual targets. For an explicitly approved whole-company deletion, unlink only that company's groups and delete the archive in the same transaction or leave it all intact. An account-only deletion never unlinks or touches any declaration. |
| Late details, restore markers, or queue updates | Recheck both rows, both identities and confounding markers under the same company guard. If evidence changed, keep both records visible pending review rather than guessing. |

The old warning-only change is not proof of historical cleanup. Rollback of a
visibility decision must reveal the original rows without requiring re-import.

## Selection guard, retested on the #82 baseline

`delete-guard.test.sql` runs the original FK fixtures and the new selection
checks in a disposable database. Selection is checked by exact company-local IDs
(set equality, not count), then the whole group is checked. A date range that
selects only one representation must not silently expand. In the app, acquire
the declaration transaction lock first, check current access and derive the
actual selection under that lock, validate before any trash/queue writes, and
hold the lock until commit. All alias changes must take the same lock. A refusal
returns no IDs and changes no records.

`selection_matches` by itself never authorizes deleting a linked group. The
existing restrictive foreign keys deliberately prohibit deleting either record
until a separate, explicit group operation is implemented. The first rollout
must not expose groups to legacy delete paths until both company and account
archive deletion are reconciled. #82 now supplies the atomic account boundary;
it does not implement group handling. No SQL in this directory is a migration.

For a fresh disposable PostgreSQL 16 database:

```sh
psql -X -v ON_ERROR_STOP=1 -d mrnode_duplicate_guard_test \
  -f scripts/alias-ledger-prototype/delete-guard.test.sql
```

Verified on PostgreSQL 16: 21 explicit rejection/selection assertions, plus
rollback and unchanged declarations, aliases, trash, and queue. Separately,
on the #82 code with the local-only read prototype, 11 integration tests passed
covering the Archive, monthly Overview and payments, actual Excel workbooks,
same-company resolution, old links, revoked access, and missing details.
The read prototype is not part of these SQL files and is not deployed.

## Local integration with actual mutations

For a new empty, disposable `mrnode_duplicate_dry_run` database on IPv4
loopback, run Prisma schema push, then run
`MRNODE_LOCAL_ALIAS_MUTATION_GUARD=1 AUTH_SECRET=fixture-secret-at-least-32-characters npx vitest run src/lib/__tests__/local-alias-mutation.integration.test.ts`
with the same loopback DATABASE_URL. The test installs its own empty ledger.
The write guard is enabled only under the test runtime and that exact local
database. It is not a migration or deployable rollout setting.

Legacy archive deletion refuses any linked group rather than implicitly
expanding a date range or removing the canonical declaration. Restore ignores
conflicting markers at enqueue and rechecks a previously queued request before
calling Customs and again before writing the response. Already confirmed
whole-company deletion removes aliases before canonical ledger records in
the same transaction as the company and its declarations. A co-owned archive
is untouched by self-service account deletion. An admin audit failure rolls
back the ledger and declarations too. A later rollout still needs a
durable reviewed alias mapping, preview binding, read-side reconciliation and
a separately approved migration and activation.

## Reconciliation at the previously audited group count

`declaration-alias-scale.integration.test.ts` reconstructs 47 pairs from
aggregate audit counts alone: 32 full-plus-short cases, 15 deliberately
ambiguous pairs, and a separate declaration without details. All identifiers,
dates, details, and amounts in the fixture are synthetic; no backup was
downloaded or copied. The dry-run script is read-only. Separately, the test
uses the real Archive, Overview, payment and XLSX paths on a disposable DB,
comparing before/active/rollback views using a temporary batch of links, not
deleting any physical declarations. This is a rehearsal, not production
activation. The ready XLSX rows and payment amounts must
not change. The test must be run only against a freshly created loopback
`mrnode_duplicate_dry_run` database after Prisma schema push:

```sh
MRNODE_DUPLICATE_DRY_RUN_TEST_DB=1 AUTH_SECRET=fixture-only-alias-test-long-secret \
  npx vitest run src/lib/__tests__/declaration-alias-scale.integration.test.ts
```

## Read-only production recheck, 12 December

The snapshot found 47 exact same-company pairs, all in one company. In 32
pairs, one row has a stored completion date and XML and the other has a
matching list-only envelope. The two recorded summary type strings differ
only by formatting in these 32: 23 `ІМ 40 ДЕ` / `ІМ / 40 / ДЕ` and 9
`ЕК 10 АА` / `ЕК / 10 / АА`. No company-local key collisions or conflicts
with a detail queue, pending restore, or deletion marker were returned in
that snapshot. The 15 remaining pairs are outside the first pilot; counts
do not authorize any merges. No database changes, raw declaration exports,
or Customs requests were performed.

The dry run checks exactly three type components, accepting only whitespace
or a single slash as separators. It does not infer missing components or
treat a genuinely different code as equivalent. The synthetic suite also
includes a wrong regime and a malformed type. Qualification still requires
fresh confirmation of the complete detail and unchanged evidence under the
company lock, not merely the aggregate shape observed in this recheck.

## Reversible one-company rehearsal

The local integration suite signs an exact preview, including company scope,
both versions' records, and hashes of stored details. A batch is limited to
32 approved pairs. The application rejects a stale proof even when the
number of candidates is unchanged. The test forces failure during the second
insert and verifies that neither half of the batch survives. A rollback receipt
binds the complete active mapping to the same scope; a wrong receipt has no
effect. Live declaration and comment records are never deleted by the apply
or rollback operation.

The real Archive, dashboard, and XLSX routes are used with the adapter
enabled only in the test runtime and exact disposable local database. The
test covers selecting the pilot company alone and alongside a second company.
The pilot view moves from 95 to 63 visible rows and back, with all 95 physical
rows still present; all 124 workbook rows and historical payment totals stay
unchanged. Before any working-site rollout, verify both original links,
PDF and comments for current/revoked roles, add a reviewed durable activation
and rollback path, and obtain company-owner authorization and release approval.

The test-only old-link adapter resolves a short record to the full one only
after verifying both rows and a current membership in the same active company.
The details page redirects and the PDF endpoint rechecks its own eligibility
before rendering. Reading comments collects both physical records without
moving history. Existing comment IDs and write permissions stay unchanged.
Owner, member, viewer, unrelated company, revoked access, and rollback are
covered by `local-alias-links.integration.test.ts`. This adapter is not
enabled on a deployed site.

## Two separate production approvals

1. **Empty schema release**, only after green checks and a fresh ready backup.
   The migration creates the link and one-slot control tables and an index.
   It does not write declaration records, links, or approvals. Keep the pilot
   off. Verify both tables are empty and normal Archive/Overview/Excel reads
   work. This schema uses database checks and generated columns; use
   `prisma migrate deploy` on production, not a schema push.
2. **Activation**, only with the named current company owner's explicit
   agreement and separate approval for the exact reviewed batch. Limit to
   the confirmed owner in the one company, at most 32 pairs and no longer
   than 48 hours. Before activation verify the maintenance guard is deployed
   and enabled. Under the same company advisory lock, recheck the exact
   snapshot (IDs, XML hashes, evidence and affected counts), ensure there is
   no other active batch, then register the links and approval together.
   If either proof or authorization changed, stop without writing anything.
   The production activation action is not provided by the local rehearsal
   command; do not run that test command in a production console.

Display requires the exact company and UTC end time in deployment settings
and a matching, non-stopped approval row with the same current owner and
pair count. Copied links do not extend access. Stopping the approval or
reaching the deadline restores the old display without restoring a backup.
The maintenance guard stays enabled while any links remain. After
separately verified undo of that exact batch, confirm link counts and
declared records, comments, PDFs, payments and Excel remain intact.
