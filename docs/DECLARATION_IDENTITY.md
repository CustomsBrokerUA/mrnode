# Declaration identity: current scope and next steps

The automatic Customs list writer uses the existing per-company declaration
write lock. An exact comparison of normalized GUID/MRN reuses a single
compatible existing row, including case/outer-whitespace variation and a late
GUID on an existing unique MRN. A nonempty conflicting identifier or multiple
matching records means no archive write and no new detail work for that list
item. Only aggregate conflict counts are logged. The list checkpoint still
means that Customs answered for those days, not that every item was applied.

This does not find the historic source of an existing duplicate or clean it
up. Both legacy list writers, the automatic writer and the restore worker
now share the normalized write resolver in this stacked draft. They still
use their existing company declaration write lock. The rule does not protect
a direct SQL writer or an out-of-date process bypassing that lock. No separate declaration-import writer exists in the runtime src
tree; the repository-root demo management scripts directly create test data
and are not production ingest paths. A later GUID with neither usable
identifier in common is not a safely inferable match.

Before any archive cleanup or database constraint:

1. Run an approved read-only inventory on a backup or tightly scoped snapshot.
   Aggregate per company (without raw identities or documents in the report):
   matching nonempty normalized GUID+MRN, GUID-only, MRN-only, blanks, one
   GUID with multiple MRNs, and one MRN with multiple GUIDs. Also count groups
   with different saved details, completion timestamps and linked objects.
2. **Release blocker:** apply and verify both separately approved non-unique
   expression indexes from `DECLARATION_IDENTITY_INDEXES.sql` on a disposable
   clone, then under the agreed production release procedure. This draft does
   not automatically apply them. Exact shared SQL on two synthetic companies
   with 20,000 rows each, prepared generic plan: 16.5–18.5 ms/candidate
   without indexes (scan), 0.018–0.083 ms with matching indexes (both used).
   The numbers are representative local measurements, not production SLOs.
   Verify validity and plan before enabling any writer changes.
3. Keep unresolved versions separate. Failures to bind must not overwrite
   details, resurrect tombstones, or turn a conflicting restore into success.
   `scripts/declaration-identity-inventory.sql` reports only counts under
   REPEATABLE READ READ ONLY, with short timeouts and no raw payload scan.
4. Design a reversible winner/alias mapping before touching historical rows.
   Preserve raw details and alternative versions, validated Customs date,
   summaries and HS-code records, comments, stable links and references,
   company scope, deletion markers, and pending detail/restore jobs. Validate
   archive/search/Excel and Overview counts on a clone. No global MRN dedup.
5. Enforce company-scoped uniqueness only on an audited canonical identity
   layer when conflicts and records lacking identifiers have a defined
   representation; take a fresh backup and verify rollback first.
