# Historical duplicates: prerequisites for permanent consolidation

This is a separate change from the read-only owner preview in #88. It does not
activate a pilot, change archive data, or authorize permanent deletion.

- Start from the guarded short/full evidence check for one approved company.
  Reconcile comments, goods codes, archive dates and the full summary. A
  missing or genuinely different nonempty value is a blocker, not an excuse
  to overwrite the full declaration. Date changes and zero versus missing
  amounts need explicit decisions. The companion relation planner checks
  these conditions without database writes.
- The 13 Dec decision removes permanent redirects from this cleanup's scope.
  Leave the full record untouched; its address stays the same. The old short
  record's own links may stop working. Do not add a migration or route merely
  to preserve them.
- For this batch, stop if a short copy has a comment; do not discard it. Do not
  replace full-record customs evidence or use the ordinary archive deletion
  path: that path can leave removal markers for the same MRN/GUID as the
  surviving declaration.
- On an isolated copy, test the surviving full record and its links, matching and revoked
  company access, comments and goods search, Excel/report totals, normal
  delete/restore, all import paths, concurrency, exact selection and rollback.
  Recheck equality/differences individually; the owner page's aggregate
  simulation alone is not permission or proof for deletion.
- Before any production operation, confirm approval for the exact current
  company/scope after a read-only check and a fresh verified backup. Stop on
  any mismatch. Leave the other 15 groups outside this batch.

## Optional experiment, not part of cleanup

`permanent-link-rehearsal.cjs` and its SQL are test-only. The resolver checks
current user/company membership in SQL, does not override an existing direct
ID, rejects cross-company mapping and stops resolving once the full record is
deleted. The archived page and full-release PDF already use a temporary alias
resolution path; the raw detail API does not. No permanent mapping is required for this cleanup.

## Short-only rehearsal (no re-download)

The isolated test deletes the short row within a deliberately rolled-back
transaction and asserts that the full payload, relations and ID are intact,
that no removal marker is created, and that normalized re-import resolves to
the survivor. This is not a production script or live data check.

For an authorized isolated snapshot, the existing dry-run accepts
`--count-relations` and reports only counts of verified pairs, date-only
differences, names, summary conflicts, missing goods codes, and copies with
comments. Counts may overlap. It does not output identities or comment bodies.
Do not treat a date-only difference as approval to change date-range results.

## Single transaction for the approved company

`joint-cleanup.cjs` previews and, separately, applies a pinned company/batch.
The preview chooses only validated short copies, validated incomplete-code
ІМ ЕЕ pairs, and truly identical full pairs. It returns metadata, not records.
Keep an identical pair's current archive winner (newer update, then ID).
The apply path requires the exact preview fingerprint plus a recently verified
backup timestamp, rechecks active owner/operator and locks the company before
rebuilding the preview. Any drift or missing evidence aborts the whole batch.
No marker is created and no Customs request is made. Test with synthetic data
before any approved use, then verify the archive and the operation receipt.
