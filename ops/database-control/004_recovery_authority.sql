-- Independent control database only. Create under the provisioning role.
CREATE TABLE mrnode_control.recovery_authority (
    installation_id uuid PRIMARY KEY REFERENCES mrnode_control.registry(installation_id),
    access_epoch integer NOT NULL CHECK (access_epoch >= 0),
    complete boolean NOT NULL DEFAULT false,
    coverage_version text,
    coverage_mask integer NOT NULL DEFAULT 0 CHECK (coverage_mask >= 0),
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object')
);
CREATE TABLE mrnode_control.recovery_observation (
    installation_id uuid NOT NULL REFERENCES mrnode_control.registry(installation_id),
    database_id text NOT NULL,
    database_revision integer NOT NULL CHECK (database_revision >= 0),
    access_epoch integer NOT NULL CHECK (access_epoch >= 0),
    checked_at timestamptz NOT NULL,
    verified_separate_restore boolean NOT NULL,
    outside_database_instance boolean NOT NULL,
    active_connection_healthy boolean NOT NULL,
    candidate_snapshot jsonb NOT NULL CHECK (jsonb_typeof(candidate_snapshot) = 'object'),
    PRIMARY KEY (installation_id,database_id,database_revision)
);
REVOKE ALL ON mrnode_control.recovery_authority, mrnode_control.recovery_observation FROM PUBLIC;
-- Both the controller and every registered writer take this transaction lock; the
-- controller only needs SELECT on these tables. The lock spans its audit commit.
CREATE FUNCTION mrnode_control.fence_recovery_authority_write() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE install_id uuid;
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.installation_id <> OLD.installation_id THEN
        RAISE EXCEPTION 'Recovery installation ID is immutable';
    END IF;
    IF TG_OP = 'DELETE' THEN install_id := OLD.installation_id;
    ELSE install_id := NEW.installation_id;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(install_id::text, 31991::bigint));
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER fence_recovery_authority_write
BEFORE INSERT OR UPDATE OR DELETE ON mrnode_control.recovery_authority
FOR EACH ROW EXECUTE FUNCTION mrnode_control.fence_recovery_authority_write();
CREATE TRIGGER fence_recovery_observation_write
BEFORE INSERT OR UPDATE OR DELETE ON mrnode_control.recovery_observation
FOR EACH ROW EXECUTE FUNCTION mrnode_control.fence_recovery_authority_write();

-- The browser and the app-facing role must never write these tables. Use a dedicated
-- trusted operator role to publish observations and current access snapshots. Advance
-- the epoch in the same authority transaction whenever access, credentials or sessions
-- change. If those writes cannot be fenced, do not enable this route.
-- Lock ordering for controller: registry -> recovery advisory lock. Operator writers
-- must never take the registry row lock after writing authority observations. Revoke
-- DDL and TRUNCATE, and never grant web runtime write access to either evidence table.
