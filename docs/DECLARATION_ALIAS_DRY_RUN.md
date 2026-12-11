# Historical copies: clone-only preview, not a cleanup tool

Restore a disposable local backup into PostgreSQL database
`mrnode_duplicate_dry_run` with no network access to the live DB. The script
accepts an explicit company and one inclusive calendar window (or all time).
It checks the database name and IPv4 loopback host, uses a timed read-only
snapshot, and has no apply option. Only aggregate counts and sums go to stdout.

```sh
DATABASE_URL='postgresql://local_read_user@127.0.0.1:5432/mrnode_duplicate_dry_run' \
  bash scripts/dry-run-declaration-aliases.sh --company-id LOCAL_SCOPE_ID \
  --from YYYY-MM-DD --to YYYY-MM-DD
```

Candidate groups are exact normalized GUID and MRN pairs within one company,
with no extra row sharing either identifier. Exactly one must have valid
stored XML matching the identifiers and an exact Customs completion event
matching its summary. The other must be a matching 60.1-only envelope. Both
must have compatible status and declaration type. Conflicts, active detail or
restore jobs, deletion markers, ambiguous evidence, and oversized XML are
not proposed. If groups exceed the cap, the command does not simulate a
partial cleanup. These checks deliberately undercount if evidence is missing.

The before/after projection is not a production UI result. It models the
same-company Archive date-or-registration screen, Overview registration and
confirmed-completion date lenses, incorporating the existing company EE
visibility. Amounts are cached Customs and invoice-UAH sums (decimal sums of
stored float values), not recalculated currency or payment values. Neither
physical date is changed. Multi-company selection, filter-specific archive
statistics, actual workbook rows and payments, independent PDF/Form gating
and caches require clone-level reconciliation before activation.

## Apply is a separate design and approval

1. Build empty, reversible, same-company alias ledger under the shared
   declaration lock. Keep both physical rows and their summary/HS/comments.
   Filter aliases before range, canonical selection, pagination and export;
   direct old links must authorize before resolving. Existing multi-company
   MRN selection is insufficient for single-company readers, detail queues
   or direct writes. Hold activation for a pair while it has pending work.
2. Use a private sealed manifest with fresh snapshot/version, exact scoped
   source/target PKs, both row and child-data fingerprints, evidence and
   queue/marker preconditions. Expose only a digest and aggregate impact.
   Under the company lock compare the entire approved batch and stop on any
   drift. Retain a ledger batch/version for exact rollback. Fail closed for
   chains, different companies, unresolved versions, and winner deletion.
3. On a clone verify old and canonical authorized/unauthorized URLs, date
   boundaries and both Overview date modes, Archive pagination, Excel preview
   and actual file, PDF, comments, and sync/restore. Capture before/after raw
   counts and business values, explain intentional duplicate corrections, and
   obtain explicit approval before applying anything. Rollback must restore
   view counts with data and historical URLs still intact.
