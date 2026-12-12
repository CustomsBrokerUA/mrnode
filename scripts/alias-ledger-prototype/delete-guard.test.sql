\set ON_ERROR_STOP on
\ir test.sql
\ir delete-guard.sql

-- No production tables: small placeholders for the two write-side effects.
CREATE TABLE trash_fixture (id text PRIMARY KEY);
CREATE TABLE queue_fixture (id text PRIMARY KEY);
INSERT INTO queue_fixture VALUES ('retained'), ('copy'), ('another-copy'), ('foreign');

CREATE FUNCTION pg_temp.assert_eq(actual text, expected text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Expected %, got %', expected, actual;
  END IF;
END $$;

SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['retained'], ARRAY['retained']), 'partial_group');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['copy'], ARRAY['copy']), 'partial_group');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['retained','copy'], ARRAY['copy','retained']), 'partial_group');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['copy','another-copy'], ARRAY['another-copy','copy']), 'partial_group');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['retained','copy','another-copy'], ARRAY['another-copy','retained','copy']), 'selection_matches');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['spare'], ARRAY['spare']), 'selection_matches');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['spare'], ARRAY['retained']), 'selection_changed');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['spare'], ARRAY['foreign']), 'selection_changed');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY['foreign'], ARRAY['foreign']), 'selection_changed');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', NULL, ARRAY['spare']), 'selection_changed');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY[NULL]::text[], ARRAY[NULL]::text[]), 'selection_changed');
SELECT pg_temp.assert_eq(check_alias_archive_selection('company-a', ARRAY[]::text[], ARRAY[]::text[]), 'selection_matches');

BEGIN;
SELECT pg_advisory_xact_lock(hashtextextended('mrnode:declarations:company-a', 0));
-- A preview initially covers the full group. A subsequent narrower actual
-- selection must not write trash or change the queue, even with a valid role.
DO $$
DECLARE chosen text[] := ARRAY['retained','copy'];
BEGIN
  IF check_alias_archive_selection('company-a', ARRAY['retained','copy','another-copy'], chosen) = 'selection_matches' THEN
    INSERT INTO trash_fixture SELECT unnest(chosen);
    DELETE FROM queue_fixture WHERE id = ANY(chosen);
  END IF;
  IF EXISTS (SELECT FROM trash_fixture)
    OR (SELECT count(*) FROM queue_fixture) <> 4
    OR (SELECT count(*) FROM "Declaration") <> 6
    OR (SELECT count(*) FROM "DeclarationAliasLedger") <> 4
  THEN RAISE EXCEPTION 'Refusal must leave all four stores unchanged'; END IF;
END $$;
ROLLBACK;
