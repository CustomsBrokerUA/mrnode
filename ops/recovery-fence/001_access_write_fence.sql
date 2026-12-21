-- Optional source-side recovery fence. Provision as a dedicated database owner.
-- Never run this file on the independent control database. Do not grant runtime
-- table ownership, DDL, superuser, or permission to set session_replication_role.
BEGIN;
CREATE SCHEMA mrnode_source_guard;
REVOKE ALL ON SCHEMA mrnode_source_guard FROM PUBLIC;
CREATE TABLE mrnode_source_guard.access_checkpoint (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    epoch bigint NOT NULL DEFAULT 0 CHECK (epoch >= 0),
    frozen boolean NOT NULL DEFAULT false
);
INSERT INTO mrnode_source_guard.access_checkpoint DEFAULT VALUES;
REVOKE ALL ON mrnode_source_guard.access_checkpoint FROM PUBLIC;

CREATE FUNCTION mrnode_source_guard.before_access_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
    -- The row is locked for the whole writer transaction. The bump rolls back
    -- with the change. False positives on no-op statements are conservative.
    UPDATE mrnode_source_guard.access_checkpoint
       SET epoch = epoch + 1
     WHERE singleton AND NOT frozen AND epoch < 9223372036854775807;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Authorization writes are paused for verified recovery' USING ERRCODE='55000';
    END IF;
    RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION mrnode_source_guard.before_access_write() FROM PUBLIC;

-- Current demo schema, explicit table coverage. DDL is atomic: one missing
-- relation aborts installation rather than silently leaving writers uncovered.
DO $$
DECLARE relation text;
BEGIN
    FOREACH relation IN ARRAY ARRAY['User','UserCompany','Company','GoogleIdentity',
        'CompanyInvitation','PasswordReset','RegistrationChallenge','RegistrationMailBudget','OperationLock']
    LOOP
        EXECUTE format('CREATE TRIGGER mrnode_access_write_fence
            BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.%I
            FOR EACH STATEMENT EXECUTE FUNCTION mrnode_source_guard.before_access_write()', relation);
    END LOOP;
END $$;

CREATE FUNCTION mrnode_source_guard.freeze_access(expected_epoch bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE current_epoch bigint;
BEGIN
    UPDATE mrnode_source_guard.access_checkpoint
       SET frozen = true
     WHERE singleton AND NOT frozen AND epoch = expected_epoch
    RETURNING epoch INTO current_epoch;
    RETURN current_epoch;
END $$;

CREATE FUNCTION mrnode_source_guard.resume_access(expected_epoch bigint) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE next_epoch bigint;
BEGIN
    -- Invalidate all evidence created under the frozen epoch before writes resume.
    UPDATE mrnode_source_guard.access_checkpoint
       SET frozen = false, epoch = epoch + 1
     WHERE singleton AND frozen AND epoch = expected_epoch AND epoch < 9223372036854775807
    RETURNING epoch INTO next_epoch;
    RETURN next_epoch;
END $$;
REVOKE ALL ON FUNCTION mrnode_source_guard.freeze_access(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION mrnode_source_guard.resume_access(bigint) FROM PUBLIC;
-- Grant only a dedicated recovery operator USAGE on this schema, SELECT on the
-- singleton and EXECUTE on freeze/resume. Never grant application checkpoint writes.
COMMIT;
