# Historical duplicates: prerequisites for permanent consolidation

This is a separate change from the read-only owner preview in #88. It does not
activate a pilot, change archive data, or authorize permanent deletion.

- Start from the guarded short/full evidence check for one approved company.
  Reconcile comments, goods codes, archive dates and the full summary. A
  missing or genuinely different nonempty value is a blocker, not an excuse
  to overwrite the full declaration. Date changes and zero versus missing
  amounts need explicit decisions. The companion relation planner checks
  these conditions without database writes.
- An operator must be able to preserve old archive, raw-detail and PDF links.
  The current temporary alias ledger references both live records and cannot
  be used after deleting the short record. Any permanent redirect must check
  the caller's current company access and stop resolving when the full
  declaration is deleted. No production aliases exist for the audited copy set.
- Preserve comment IDs, author and timestamps when moving them. Do not
  replace full-record customs evidence or use the ordinary archive deletion
  path: that path can leave removal markers for the same MRN/GUID as the
  surviving declaration.
- On an isolated copy, test current links from both IDs, matching and revoked
  company access, comments and goods search, Excel/report totals, normal
  delete/restore, all import paths, concurrency, exact selection and rollback.
  Recheck equality/differences individually; the owner page's aggregate
  simulation alone is not permission or proof for deletion.
- Before any production operation, confirm approval for the exact current
  company/scope after a read-only check and a fresh verified backup. Stop on
  any mismatch. Leave the other 15 groups outside this batch.

## Synthetic proof of an old address

`permanent-link-rehearsal.cjs` and its SQL are test-only. The resolver checks
current user/company membership in SQL, does not override an existing direct
ID, rejects cross-company mapping and stops resolving once the full record is
deleted. The archived page and full-release PDF already use a temporary alias
resolution path; the raw detail API does not. All three callers need their
own exact access tests before introducing any permanent mapping. A controlled
decision is still needed on whether a later restore should revive old links.
