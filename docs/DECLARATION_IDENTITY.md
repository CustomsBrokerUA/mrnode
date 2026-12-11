# Declaration identity: current scope and next steps

The automatic Customs list writer uses the existing per-company declaration
write lock. An exact comparison of normalized GUID/MRN reuses a single
compatible existing row, including case/outer-whitespace variation and a late
GUID on an existing unique MRN. A nonempty conflicting identifier or multiple
matching records means no archive write and no new detail work for that list
item. Only aggregate conflict counts are logged. The list checkpoint still
means that Customs answered for those days, not that every item was applied.

This does not find the historic source of an existing duplicate or clean it
up. Manual/legacy list writes have two independent exact-match call sites;
restoration uses a separate case-insensitive OR lookup. All use the company
write guard today, but should share one normalized resolver and conflict
contract. No separate declaration-import writer exists in the runtime src
tree; the repository-root demo management scripts directly create test data
and are not production ingest paths. A later GUID with neither usable
identifier in common is not a safely inferable match.

Before any archive cleanup or database constraint:

1. Run an approved read-only inventory on a backup or tightly scoped snapshot.
   Aggregate per company (without raw identities or documents in the report):
   matching nonempty normalized GUID+MRN, GUID-only, MRN-only, blanks, one
   GUID with multiple MRNs, and one MRN with multiple GUIDs. Also count groups
   with different saved details, completion timestamps and linked objects.
2. Capture synthetic query timings at real archive sizes. Current lookup can
   use the company filter, but normalized expressions have no dedicated
   index and may scan that company's identities once per candidate. Consider
   non-unique normalized lookup indexes before any uniqueness rollout.
3. Make the same transactional resolver authoritative for automatic, legacy
   and restoration writers. Preserve unresolved versions separately;
   failures to bind must not overwrite details or resurrect tombstones.
4. Design a reversible winner/alias mapping before touching historical rows.
   Preserve raw details and alternative versions, validated Customs date,
   summaries and HS-code records, comments, stable links and references,
   company scope, deletion markers, and pending detail/restore jobs. Validate
   archive/search/Excel and Overview counts on a clone. No global MRN dedup.
5. Enforce company-scoped uniqueness only on an audited canonical identity
   layer when conflicts and records lacking identifiers have a defined
   representation; take a fresh backup and verify rollback first.
