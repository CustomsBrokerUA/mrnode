-- QA only: this adapter is intentionally not compatible with the application schema.
-- Place it only in freshly created synthetic rehearsal databases. No credentials,
-- mail addresses, declarations or provider data are read or passed to control storage.
BEGIN;
CREATE SCHEMA mrnode_synthetic_access;
REVOKE ALL ON SCHEMA mrnode_synthetic_access FROM PUBLIC;
CREATE FUNCTION mrnode_synthetic_access.read_frozen_snapshot(expected_epoch bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog AS $$
DECLARE result jsonb;
BEGIN
    -- Rows are read after a committed freeze and while holding its checkpoint
    -- row lock. Transaction completion releases the read lock, not the freeze.
    PERFORM 1 FROM mrnode_source_guard.access_checkpoint
      WHERE singleton AND frozen AND epoch=expected_epoch FOR SHARE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NOT EXISTS (SELECT 1 FROM public."User" WHERE enabled AND administrator) THEN
        RETURN NULL;
    END IF;
    SELECT jsonb_build_object(
      'accounts', (SELECT coalesce(jsonb_agg(jsonb_build_object(
         'subject', id, 'enabled', enabled, 'administrator', administrator,
         'sessionVersion', session_version, 'credentialEpoch', credential_epoch) ORDER BY id), '[]'::jsonb)
         FROM public."User"),
      'grants', (SELECT coalesce(jsonb_agg(jsonb_build_object(
         'subject', membership.user_id, 'company', membership.company_id,
         'role', membership.role) ORDER BY membership.user_id,membership.company_id), '[]'::jsonb)
         FROM public."UserCompany" membership
         JOIN public."User" account ON account.id=membership.user_id
         JOIN public."Company" company ON company.id=membership.company_id
         WHERE membership.active AND account.enabled AND company.active)
    ) INTO result;
    RETURN result;
END $$;
REVOKE ALL ON FUNCTION mrnode_synthetic_access.read_frozen_snapshot(bigint) FROM PUBLIC;
COMMIT;
