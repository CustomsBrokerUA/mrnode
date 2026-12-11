-- Read-only aggregate. Prefer a disposable restore of a current backup.
-- No company identifiers, declarations, XML, tokens, or dates leave the query.
-- Limit one run to a short statement; do not remove the timeouts on a live DB.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '8s';
SET LOCAL lock_timeout = '1s';
WITH normalized AS MATERIALIZED (
    SELECT d.id, d."companyId",
           nullif(lower(btrim(d."customsId", U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff') COLLATE "C"),'') AS guid,
           nullif(upper(btrim(d.mrn, U&'\0009\000a\000b\000c\000d\0020\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000\feff') COLLATE "C"),'') AS mrn
    FROM "Declaration" d
), duplicate_pairs AS MATERIALIZED (
    SELECT "companyId", guid, mrn, count(*) AS records
    FROM normalized WHERE guid IS NOT NULL AND mrn IS NOT NULL
    GROUP BY "companyId", guid, mrn HAVING count(*)>1
), paired_evidence AS (
    SELECT p."companyId", p.guid, p.mrn,
           count(DISTINCT s."customsCompletedAt") AS different_confirmed_dates,
           count(DISTINCT n.id) FILTER (WHERE EXISTS (
               SELECT 1 FROM "DeclarationComment" c WHERE c."declarationId"=n.id
           )) AS records_with_comments
    FROM duplicate_pairs p JOIN normalized n
      ON p."companyId"=n."companyId" AND p.guid=n.guid AND p.mrn=n.mrn
    LEFT JOIN "DeclarationSummary" s ON s."declarationId"=n.id
    GROUP BY p."companyId", p.guid, p.mrn
), guid_conflicts AS (
    SELECT 1 FROM normalized WHERE guid IS NOT NULL AND mrn IS NOT NULL
    GROUP BY "companyId", guid HAVING count(DISTINCT mrn)>1
), mrn_conflicts AS (
    SELECT 1 FROM normalized WHERE guid IS NOT NULL AND mrn IS NOT NULL
    GROUP BY "companyId", mrn HAVING count(DISTINCT guid)>1
)
SELECT count(*) AS archived_rows,
       count(*) FILTER (WHERE guid IS NULL AND mrn IS NULL) AS no_identifier,
       count(*) FILTER (WHERE guid IS NOT NULL AND mrn IS NULL) AS guid_only_rows,
       count(*) FILTER (WHERE guid IS NULL AND mrn IS NOT NULL) AS mrn_only_rows,
       (SELECT count(*) FROM duplicate_pairs) AS duplicate_pair_groups,
       (SELECT coalesce(sum(records),0) FROM duplicate_pairs) AS rows_in_duplicate_pairs,
       (SELECT count(*) FROM guid_conflicts) AS guids_with_conflicting_mrns,
       (SELECT count(*) FROM mrn_conflicts) AS mrns_with_conflicting_guids,
       (SELECT count(*) FROM paired_evidence WHERE different_confirmed_dates>1) AS duplicate_groups_with_different_confirmed_dates,
       (SELECT count(*) FROM paired_evidence WHERE records_with_comments>0) AS duplicate_groups_with_comments
FROM normalized;
ROLLBACK;
