-- Prototype only. Run after schema.sql in a disposable database.
-- Caller must acquire the existing company declaration xact lock BEFORE
-- reading the actual archive selection and retain it through all writes.
-- Return selectability, not authority to delete. Permission checks and
-- any group unlink/delete require a separate explicitly authorized caller.
CREATE FUNCTION check_alias_archive_selection(
  company_scope text, confirmed_ids text[], actual_ids text[]
) RETURNS text LANGUAGE sql STABLE AS $$
  WITH chosen AS (
    SELECT DISTINCT id FROM unnest(actual_ids) AS v(id)
  ), confirmed AS (
    SELECT DISTINCT id FROM unnest(confirmed_ids) AS v(id)
  ), touched_groups AS (
    SELECT DISTINCT COALESCE(entry."canonicalId", entry."declarationId") AS id
    FROM chosen
    JOIN "DeclarationAliasLedger" entry
      ON entry."companyId" = company_scope AND entry."declarationId" = chosen.id
  )
  SELECT CASE
    WHEN company_scope IS NULL OR confirmed_ids IS NULL OR actual_ids IS NULL THEN 'selection_changed'
    WHEN EXISTS (SELECT FROM chosen WHERE id IS NULL)
      OR EXISTS (SELECT FROM confirmed WHERE id IS NULL)
      OR EXISTS (SELECT id FROM chosen EXCEPT SELECT id FROM confirmed)
      OR EXISTS (SELECT id FROM confirmed EXCEPT SELECT id FROM chosen)
      OR EXISTS (
        SELECT FROM chosen WHERE NOT EXISTS (
          SELECT FROM "Declaration" d WHERE d."companyId" = company_scope AND d."id" = chosen.id
        )
      ) THEN 'selection_changed'
    WHEN EXISTS (
      SELECT FROM touched_groups g
      WHERE NOT EXISTS (SELECT FROM chosen WHERE id = g.id)
      OR EXISTS (
        SELECT FROM "DeclarationAliasLedger" sibling
        WHERE sibling."companyId" = company_scope AND sibling."canonicalId" = g.id
          AND NOT EXISTS (SELECT FROM chosen WHERE id = sibling."declarationId")
      )
    ) THEN 'partial_group'
    ELSE 'selection_matches'
  END
$$;
